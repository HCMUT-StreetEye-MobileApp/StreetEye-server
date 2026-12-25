-- One immutable follow-up per report. The original observation, hash and receipt
-- remain valid even if a disconnected client later replays the original POST.
CREATE TABLE streeteye_private.report_classifications (
  report_id uuid PRIMARY KEY REFERENCES public.reports(report_id) ON DELETE RESTRICT,
  hazard_type text NOT NULL CHECK (hazard_type IN ('pothole','flood','roadwork')),
  corrected_at timestamptz NOT NULL,
  applied_to_hazard boolean NOT NULL
);
REVOKE ALL ON streeteye_private.report_classifications
  FROM PUBLIC, anon, authenticated, service_role, streeteye_backend;

CREATE FUNCTION streeteye_private.report_classification(a uuid, r uuid, m text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT jsonb_build_object(
    'report_id', p.report_id, 'hazard_id', p.hazard_id,
    'original_hazard_type', p.hazard_type, 'hazard_type', coalesce(c.hazard_type,p.hazard_type),
    'eligibility', p.eligibility, 'corrected_at', c.corrected_at,
    'applied_to_hazard', coalesce(c.applied_to_hazard,false),
    'editable_until', CASE WHEN p.source='manual' AND p.hazard_type='unknown' AND c.report_id IS NULL
      THEN p.received_at + interval '30 minutes' END)
  FROM public.reports p LEFT JOIN streeteye_private.report_classifications c USING(report_id)
  WHERE p.report_id=r AND p.contributor_id=a AND p.data_mode=m
$$;

CREATE FUNCTION streeteye_private.classify_report(a uuid, r uuid, m text, typ text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.reports; h public.hazards; last_edit streeteye_private.report_classifications;
  t timestamptz; applied boolean:=false;
BEGIN
  IF typ IS NULL OR typ NOT IN ('pothole','flood','roadwork') THEN
    RAISE EXCEPTION USING ERRCODE='SE424';
  END IF;
  IF NOT EXISTS (SELECT FROM public.contributors WHERE contributor_id=a AND disabled_at IS NULL FOR SHARE)
    THEN RAISE EXCEPTION USING ERRCODE='SE403'; END IF;
  -- Same lock order as submit_event, so a vote or a concurrent report cannot
  -- arrive between the exclusivity check and the update of a pending point.
  PERFORM pg_advisory_xact_lock(19370008,hashtext(m));
  SELECT * INTO p FROM public.reports
    WHERE report_id=r AND contributor_id=a AND data_mode=m FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='SE404'; END IF;
  SELECT * INTO last_edit FROM streeteye_private.report_classifications WHERE report_id=r;
  IF FOUND AND last_edit.hazard_type=typ THEN
    RETURN streeteye_private.report_classification(a,r,m);
  END IF;
  IF p.source<>'manual' OR p.hazard_type<>'unknown' OR last_edit.report_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='SE410';
  END IF;
  t:=date_trunc('milliseconds',clock_timestamp());
  IF t>=p.received_at+interval '30 minutes' THEN RAISE EXCEPTION USING ERRCODE='SE411'; END IF;

  -- A rider can clarify their observation, never relabel another rider's
  -- evidence, merge parallel roads or revive a previous episode.
  IF p.hazard_id IS NOT NULL AND p.eligibility='eligible' THEN
    SELECT * INTO h FROM public.hazards WHERE hazard_id=p.hazard_id AND data_mode=m FOR UPDATE;
    IF h.status='pending' AND h.hazard_type='unknown' AND h.expires_at>t
      AND NOT EXISTS (SELECT FROM public.reports WHERE hazard_id=h.hazard_id AND report_id<>r)
      AND NOT EXISTS (SELECT FROM public.verifications WHERE hazard_id=h.hazard_id)
      AND NOT EXISTS (
        SELECT FROM public.hazards other WHERE other.data_mode=m AND other.hazard_type=typ
          AND extensions.st_dwithin(other.location,h.location,20)
          AND ((other.status IN ('pending','active','expired') AND other.expires_at>=p.observed_at)
            OR (other.status='resolved' AND other.updated_at>=p.observed_at))
      ) THEN
      UPDATE public.hazards SET hazard_type=typ, updated_at=t, row_version=row_version+1,
        expires_at=p.observed_at+streeteye_private.evidence_ttl(typ)
        WHERE hazard_id=h.hazard_id;
      PERFORM streeteye_private.recalculate(h.hazard_id);
      applied:=true;
    END IF;
  END IF;
  INSERT INTO streeteye_private.report_classifications VALUES(r,typ,t,applied);
  RETURN streeteye_private.report_classification(a,r,m);
END $$;

REVOKE ALL ON FUNCTION streeteye_private.report_classification(uuid,uuid,text),
  streeteye_private.classify_report(uuid,uuid,text,text)
  FROM PUBLIC,anon,authenticated,service_role,streeteye_backend;
GRANT EXECUTE ON FUNCTION streeteye_private.report_classification(uuid,uuid,text),
  streeteye_private.classify_report(uuid,uuid,text,text) TO streeteye_backend;
