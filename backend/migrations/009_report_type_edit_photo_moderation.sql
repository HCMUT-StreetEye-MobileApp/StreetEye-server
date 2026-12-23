-- E4: the owner corrects a quick report sent as "unknown" once, within a short window.
-- C8/C18: maintainers move evidence photos from pending to approved or rejected.
-- The original payload, fingerprint and receipt stay immutable. Both histories are append-only.

CREATE TABLE public.report_type_changes (
  -- One correction per report. A second request with the same type replays it.
  report_id uuid PRIMARY KEY REFERENCES public.reports ON DELETE RESTRICT,
  contributor_id uuid NOT NULL REFERENCES public.contributors ON DELETE RESTRICT,
  from_type text NOT NULL CHECK (from_type = 'unknown'),
  to_type text NOT NULL CHECK (to_type IN ('pothole','flood','roadwork')),
  -- Hazard the report supported before the change, and what happened to it.
  hazard_id uuid,
  hazard_action text NOT NULL CHECK (hazard_action IN ('none','retyped','detached')),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (hazard_action = 'none' OR hazard_id IS NOT NULL)
);
CREATE INDEX report_type_changes_contributor ON public.report_type_changes(contributor_id);

CREATE TABLE public.photo_moderation_events (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL,
  photo_no integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES public.contributors ON DELETE RESTRICT,
  from_status text NOT NULL CHECK (from_status IN ('pending','approved','rejected')),
  to_status text NOT NULL CHECK (to_status IN ('approved','rejected')),
  reason text CHECK (reason IS NULL OR length(btrim(reason)) BETWEEN 1 AND 500),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (from_status <> to_status),
  FOREIGN KEY (report_id,photo_no) REFERENCES public.report_photos ON DELETE RESTRICT
);
CREATE INDEX photo_moderation_history ON public.photo_moderation_events(report_id,photo_no,occurred_at DESC);
CREATE INDEX photo_moderation_actor ON public.photo_moderation_events(actor_id);
CREATE INDEX report_photos_moderation ON public.report_photos(moderation_status,uploaded_at);

CREATE TRIGGER report_type_changes_append_only BEFORE UPDATE OR DELETE ON public.report_type_changes
FOR EACH ROW EXECUTE FUNCTION public.streeteye_append_only();
CREATE TRIGGER photo_moderation_append_only BEFORE UPDATE OR DELETE ON public.photo_moderation_events
FOR EACH ROW EXECUTE FUNCTION public.streeteye_append_only();

-- Same closure as 001: Express is the only client, through the private functions below.
DO $$
DECLARE obj text; principal text;
BEGIN
  FOREACH obj IN ARRAY ARRAY['report_type_changes','photo_moderation_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',obj);
    FOREACH principal IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role','streeteye_backend'] LOOP
      IF principal='PUBLIC' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %s',obj,
          CASE WHEN principal='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(principal) END);
      END IF;
    END LOOP;
  END LOOP;
END $$;

-- Keep in step with policy.experimental.report_type_edit_window_seconds in src/contracts/schemas.ts.
CREATE FUNCTION streeteye_private.report_type_edit_window() RETURNS interval
 LANGUAGE sql IMMUTABLE SET search_path='' AS $$ SELECT interval '30 minutes' $$;

CREATE FUNCTION streeteye_private.report_classification(p_report uuid) RETURNS jsonb
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('report_id',p.report_id,'hazard_type',p.hazard_type,
  'original_hazard_type',coalesce(c.from_type,p.hazard_type),
  'corrected_at',to_char(c.changed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'editable_until',CASE WHEN c.report_id IS NULL AND p.hazard_type='unknown' AND p.source<>'seed'
    THEN to_char((p.received_at+streeteye_private.report_type_edit_window()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
  'hazard_id',p.hazard_id,'eligibility',p.eligibility)
 FROM public.reports p LEFT JOIN public.report_type_changes c ON c.report_id=p.report_id
 WHERE p.report_id=p_report
$$;

-- An unknown report never joins an existing hazard (008 requires a known type to match),
-- so an attached unknown report is the only evidence of the hazard it created. That hazard
-- takes the new type and its TTL. If other reports support the hazard, the report leaves it
-- for review instead. Matching is not re-run: a needs_review report stays for maintainers.
CREATE FUNCTION streeteye_private.reclassify_report(p_actor uuid,p_report uuid,p_mode text,p_type text) RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE rep public.reports; prior public.report_type_changes; h public.hazards; action text:='none';
 t timestamptz:=date_trunc('milliseconds',clock_timestamp());
BEGIN
 IF p_type IS NULL OR p_type NOT IN ('pothole','flood','roadwork') THEN RAISE EXCEPTION 'Invalid hazard type' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT FROM public.contributors WHERE contributor_id=p_actor AND disabled_at IS NULL FOR SHARE) THEN RAISE EXCEPTION USING ERRCODE='SE403'; END IF;
 -- Same lock as submit_event: a retyped hazard changes which new reports can match it.
 PERFORM pg_advisory_xact_lock(19370008,hashtext(p_mode));
 SELECT * INTO rep FROM public.reports WHERE report_id=p_report AND contributor_id=p_actor AND data_mode=p_mode AND source<>'seed' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='SE404'; END IF;
 SELECT * INTO prior FROM public.report_type_changes WHERE report_id=p_report;
 IF FOUND THEN
  IF prior.to_type<>p_type THEN RAISE EXCEPTION USING ERRCODE='SE412'; END IF;
  RETURN jsonb_build_object('replay',true,'body',streeteye_private.report_classification(p_report));
 END IF;
 IF rep.hazard_type<>'unknown' THEN RAISE EXCEPTION USING ERRCODE='SE412'; END IF;
 IF t>rep.received_at+streeteye_private.report_type_edit_window() THEN RAISE EXCEPTION USING ERRCODE='SE410'; END IF;
 IF rep.hazard_id IS NOT NULL THEN
  SELECT * INTO STRICT h FROM public.hazards WHERE hazard_id=rep.hazard_id FOR UPDATE;
  action:=CASE WHEN EXISTS(SELECT FROM public.reports o WHERE o.hazard_id=h.hazard_id AND o.report_id<>p_report) THEN 'detached'
   WHEN h.status<>'rejected' THEN 'retyped' ELSE 'none' END;
 END IF;
 INSERT INTO public.report_type_changes(report_id,contributor_id,from_type,to_type,hazard_id,hazard_action,changed_at)
  VALUES(p_report,p_actor,'unknown',p_type,rep.hazard_id,action,t);
 UPDATE public.reports SET hazard_type=p_type,
  hazard_id=CASE WHEN action='detached' THEN NULL ELSE hazard_id END,
  eligibility=CASE WHEN action='detached' THEN 'needs_review' ELSE eligibility END,
  ineligibility_reason=CASE WHEN action='detached' THEN 'NEEDS_REVIEW' ELSE ineligibility_reason END
  WHERE report_id=p_report;
 IF action='retyped' THEN
  -- last_observed_at already includes still_present verifications, as in submit_event.
  UPDATE public.hazards SET hazard_type=p_type,
   expires_at=CASE WHEN status IN ('pending','active') THEN last_observed_at+streeteye_private.evidence_ttl(p_type) ELSE expires_at END,
   updated_at=t,row_version=row_version+1 WHERE hazard_id=h.hazard_id;
 END IF;
 IF action<>'none' THEN PERFORM streeteye_private.recalculate(h.hazard_id); END IF;
 RETURN jsonb_build_object('replay',false,'body',streeteye_private.report_classification(p_report));
END $$;

-- 004 plus the current classification. receipt and observation remain the original ones.
CREATE OR REPLACE FUNCTION streeteye_private.own_report(a uuid,r uuid,m text) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('receipt',e.receipt,'observation',e.observation,'photos',coalesce((
 SELECT jsonb_agg(jsonb_build_object('photo_no',photo_no,'mime_type',mime_type,'captured_at',captured_at,'uploaded_at',uploaded_at,
 'caption',caption,'moderation_status',moderation_status,'url','/api/v1/reports/'||r||'/photos/'||photo_no,'url_expires_at',NULL) ORDER BY photo_no)
 FROM public.report_photos WHERE report_id=r),'[]'::jsonb),'classification',streeteye_private.report_classification(p.report_id))
 FROM public.reports p JOIN streeteye_private.event_receipts e ON e.actor=p.contributor_id AND e.kind='report' AND e.event=p.client_event_id
 WHERE p.report_id=r AND p.contributor_id=a AND p.data_mode=m
$$;

CREATE FUNCTION streeteye_private.require_maintainer(p_actor uuid) RETURNS void
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.contributors WHERE contributor_id=p_actor AND role='maintainer' AND disabled_at IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE='SE403';
 END IF;
END $$;

-- Pending photos oldest first, so the queue drains in upload order. Other states newest first.
CREATE FUNCTION streeteye_private.moderation_queue(p_actor uuid,p_mode text,p_status text,p_limit integer) RETURNS jsonb
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM streeteye_private.require_maintainer(p_actor);
 RETURN (SELECT coalesce(jsonb_agg(item ORDER BY pos),'[]'::jsonb) FROM (
  SELECT row_number() OVER (ORDER BY CASE WHEN p_status='pending' THEN p.uploaded_at END, p.uploaded_at DESC, p.report_id, p.photo_no) pos,
   jsonb_build_object('report_id',p.report_id,'photo_no',p.photo_no,'mime_type',p.mime_type,
   'uploaded_at',to_char(p.uploaded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'captured_at',to_char(p.captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'caption',p.caption,'moderation_status',p.moderation_status,
   'moderated_at',(SELECT to_char(max(e.occurred_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     FROM public.photo_moderation_events e WHERE e.report_id=p.report_id AND e.photo_no=p.photo_no),
   'hazard_type',x.hazard_type,'hazard_id',x.hazard_id,'hazard_status',h.status,
   'url','/api/v1/moderation/photos/'||p.report_id||'/'||p.photo_no) item
  FROM public.report_photos p JOIN public.reports x ON x.report_id=p.report_id
  JOIN streeteye_private.photo_bytes b ON b.report_id=p.report_id AND b.photo_no=p.photo_no
  LEFT JOIN public.hazards h ON h.hazard_id=x.hazard_id
  WHERE x.data_mode=p_mode AND p.moderation_status=p_status
  ORDER BY pos LIMIT greatest(1,least(p_limit,100))
 ) items);
END $$;

CREATE FUNCTION streeteye_private.moderation_photo(p_actor uuid,p_report uuid,p_mode text,p_photo integer) RETURNS TABLE(mime text,content bytea)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM streeteye_private.require_maintainer(p_actor);
 RETURN QUERY SELECT p.mime_type,b.content FROM public.reports x JOIN public.report_photos p ON p.report_id=x.report_id
  JOIN streeteye_private.photo_bytes b ON b.report_id=p.report_id AND b.photo_no=p.photo_no
  WHERE x.report_id=p_report AND x.data_mode=p_mode AND p.photo_no=p_photo;
END $$;

-- approved -> rejected revokes a public photo: the next evidence download returns 404.
-- Repeating the current decision replays it without a new history row.
CREATE FUNCTION streeteye_private.moderate_photo(p_actor uuid,p_report uuid,p_mode text,p_photo integer,p_decision text,p_reason text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE current_status text; t timestamptz:=date_trunc('milliseconds',clock_timestamp()); replay boolean:=false; last_at timestamptz;
BEGIN
 IF p_decision IS NULL OR p_decision NOT IN ('approved','rejected') THEN RAISE EXCEPTION 'Invalid decision' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT FROM public.contributors WHERE contributor_id=p_actor AND role='maintainer' AND disabled_at IS NULL FOR SHARE) THEN
  RAISE EXCEPTION USING ERRCODE='SE403';
 END IF;
 SELECT p.moderation_status INTO current_status FROM public.report_photos p JOIN public.reports x ON x.report_id=p.report_id
  WHERE p.report_id=p_report AND p.photo_no=p_photo AND x.data_mode=p_mode FOR UPDATE OF p;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='SE404'; END IF;
 IF current_status=p_decision THEN
  replay:=true;
  SELECT max(occurred_at) INTO last_at FROM public.photo_moderation_events WHERE report_id=p_report AND photo_no=p_photo;
 ELSE
  UPDATE public.report_photos SET moderation_status=p_decision WHERE report_id=p_report AND photo_no=p_photo;
  INSERT INTO public.photo_moderation_events(report_id,photo_no,actor_id,from_status,to_status,reason,occurred_at)
   VALUES(p_report,p_photo,p_actor,current_status,p_decision,nullif(btrim(p_reason),''),t);
  last_at:=t;
 END IF;
 RETURN jsonb_build_object('replay',replay,'body',jsonb_build_object('report_id',p_report,'photo_no',p_photo,
  'moderation_status',p_decision,'moderated_at',to_char(last_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
END $$;

REVOKE ALL ON FUNCTION streeteye_private.report_type_edit_window(),streeteye_private.report_classification(uuid),
 streeteye_private.reclassify_report(uuid,uuid,text,text),streeteye_private.require_maintainer(uuid),
 streeteye_private.moderation_queue(uuid,text,text,integer),streeteye_private.moderation_photo(uuid,uuid,text,integer),
 streeteye_private.moderate_photo(uuid,uuid,text,integer,text,text)
 FROM PUBLIC,anon,authenticated,service_role,streeteye_backend;
GRANT EXECUTE ON FUNCTION streeteye_private.reclassify_report(uuid,uuid,text,text),
 streeteye_private.moderation_queue(uuid,text,text,integer),streeteye_private.moderation_photo(uuid,uuid,text,integer),
 streeteye_private.moderate_photo(uuid,uuid,text,integer,text,text) TO streeteye_backend;
