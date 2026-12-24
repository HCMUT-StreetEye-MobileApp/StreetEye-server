-- Deferred constraint triggers fire at COMMIT, after the SECURITY DEFINER write
-- functions (submit_event, decay_batch, reclassify_report, ...) have returned.
-- They then run as the session role. streeteye_backend has no table privileges,
-- so every write that inserted or updated a hazard failed at COMMIT with 42501
-- (permission denied for table hazards) and the API answered 503.
-- Run them as their owner, like the functions that queue them. Their search_path
-- is already pinned to pg_catalog and EXECUTE stays revoked from every API role;
-- trigger functions cannot be called directly anyway.
ALTER FUNCTION public.streeteye_require_hazard_evidence() SECURITY DEFINER;
ALTER FUNCTION public.streeteye_check_predecessor() SECURITY DEFINER;
-- No runtime function writes catalog images today; same fix before one does.
ALTER FUNCTION public.streeteye_require_image_link() SECURITY DEFINER;
