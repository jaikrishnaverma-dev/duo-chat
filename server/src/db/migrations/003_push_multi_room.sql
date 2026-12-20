ALTER TABLE push_subscriptions
  DROP INDEX uniq_push_endpoint,
  ADD UNIQUE KEY uniq_push_member_endpoint (member_id, endpoint);
