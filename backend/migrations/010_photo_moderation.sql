-- C8/C18: maintainers move evidence photos from pending to approved or rejected.
-- The history is append-only. Post-ride classification lives in migration 009.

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

CREATE TRIGGER photo_moderation_append_only BEFORE UPDATE OR DELETE ON public.photo_moderation_events
FOR EACH ROW EXECUTE FUNCTION public.streeteye_append_only();

-- Same closure as 001: Express is the only client, through the private functions below.
DO $$
DECLARE obj text; principal text;
BEGIN
  FOREACH obj IN ARRAY ARRAY['photo_moderation_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',obj);
    FOREACH principal IN ARRAY ARRAY['PUBLIC','anon','authenticated','service_role','streeteye_backend'] LOOP
      IF principal='PUBLIC' OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname=principal) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %s',obj,
          CASE WHEN principal='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(principal) END);
      END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE FUNCTION streeteye_private.require_maintainer(p_actor uuid) RETURNS void
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.contributors WHERE contributor_id=p_actor AND role='maintainer' AND disabled_at IS NULL) THEN
  RAISE EXCEPTION USING ERRCODE='SE403';
 END IF;
END $$;

-- Pending photos oldest first, so the queue drains in upload order. Other states newest first.
-- reports.hazard_type keeps the original observation, so show the owner's later choice (009) when there is one.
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
   'hazard_type',coalesce(c.hazard_type,x.hazard_type),'hazard_id',x.hazard_id,'hazard_status',h.status,
   'url','/api/v1/moderation/photos/'||p.report_id||'/'||p.photo_no) item
  FROM public.report_photos p JOIN public.reports x ON x.report_id=p.report_id
  JOIN streeteye_private.photo_bytes b ON b.report_id=p.report_id AND b.photo_no=p.photo_no
  LEFT JOIN streeteye_private.report_classifications c ON c.report_id=x.report_id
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

REVOKE ALL ON FUNCTION streeteye_private.require_maintainer(uuid),
 streeteye_private.moderation_queue(uuid,text,text,integer),streeteye_private.moderation_photo(uuid,uuid,text,integer),
 streeteye_private.moderate_photo(uuid,uuid,text,integer,text,text)
 FROM PUBLIC,anon,authenticated,service_role,streeteye_backend;
GRANT EXECUTE ON FUNCTION streeteye_private.moderation_queue(uuid,text,text,integer),streeteye_private.moderation_photo(uuid,uuid,text,integer),
 streeteye_private.moderate_photo(uuid,uuid,text,integer,text,text) TO streeteye_backend;
