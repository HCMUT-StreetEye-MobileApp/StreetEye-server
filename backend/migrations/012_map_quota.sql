-- Keep one counter per provider operation, never a location, search or device ID.
CREATE TABLE streeteye_private.map_usage (
  operation text PRIMARY KEY CHECK (operation IN ('autocomplete','place','route')),
  usage_day date NOT NULL,
  used integer NOT NULL CHECK (used > 0)
);
REVOKE ALL ON streeteye_private.map_usage FROM PUBLIC,anon,authenticated,service_role,streeteye_backend;

-- Reserve each outbound request, including a retry. Concurrent workers share the row lock.
CREATE FUNCTION streeteye_private.reserve_map_call(p_operation text,p_limit integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE today date := (clock_timestamp() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000000 THEN RETURN false; END IF;
  INSERT INTO streeteye_private.map_usage AS u(operation,usage_day,used)
    VALUES(p_operation,today,1)
    ON CONFLICT(operation) DO UPDATE SET usage_day=today,
      used=CASE WHEN u.usage_day<today THEN 1 ELSE u.used+1 END
    WHERE u.usage_day<today OR (u.usage_day=today AND u.used<p_limit);
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION streeteye_private.reserve_map_call(text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION streeteye_private.reserve_map_call(text,integer) TO streeteye_backend;
