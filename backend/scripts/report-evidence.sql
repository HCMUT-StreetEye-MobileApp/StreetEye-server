-- Aggregate only. $1 = report_id, $2 = client_event_id, $3 = DATA_MODE.
WITH matched AS (
  SELECT r.contributor_id, r.client_event_id, r.report_id, r.received_at, r.payload_hash
  FROM public.reports r
  WHERE r.report_id=$1::uuid AND r.client_event_id=$2::uuid AND r.data_mode=$3 AND r.source<>'seed'
)
SELECT count(*)::int AS reports,
  count(e.event)::int AS receipts,
  count(*) FILTER (WHERE e.fingerprint=m.payload_hash AND e.receipt->>'report_id'=m.report_id::text
    AND e.receipt->>'client_event_id'=m.client_event_id::text AND e.receipt->>'data_mode'=$3)::int AS matches,
  max(m.received_at) AS received_at
FROM matched m LEFT JOIN streeteye_private.event_receipts e
ON e.actor=m.contributor_id AND e.event=m.client_event_id AND e.kind='report';
