-- Three simple (single-table) stored procedures used directly by application repositories.
-- None of these issue COMMIT or ROLLBACK, so they participate seamlessly inside Prisma $transaction blocks.

-- 1. Mark a single notification as READ for its recipient (table: notifications)
CREATE OR REPLACE PROCEDURE mark_notification_read(
  IN p_notification_id uuid,
  IN p_recipient_id uuid,
  INOUT updated_count integer DEFAULT 0
)
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE notifications
  SET status = 'READ'::"NotificationStatus"
  WHERE notification_id = p_notification_id
    AND recipient_id = p_recipient_id;

  GET DIAGNOSTICS updated_count = ROW_COUNT;
END;
$$;

-- 2. Concurrency-guarded provider verification document status update (table: providers)
CREATE OR REPLACE PROCEDURE review_provider_docs(
  IN p_provider_id uuid,
  IN p_from_status text,
  IN p_to_status text,
  IN p_admin_id uuid DEFAULT NULL,
  IN p_verified_at timestamp DEFAULT NULL,
  INOUT updated_count integer DEFAULT 0
)
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE providers
  SET doc_status = p_to_status::"ProviderDocStatus",
      verified_by_admin_id = p_admin_id,
      verified_at = p_verified_at
  WHERE u_id = p_provider_id
    AND doc_status = p_from_status::"ProviderDocStatus";

  GET DIAGNOSTICS updated_count = ROW_COUNT;
END;
$$;

-- 3. Persist a provider's recomputed average rating (table: providers)
CREATE OR REPLACE PROCEDURE update_provider_avg_rating(
  IN p_provider_id uuid,
  IN p_avg_rating numeric DEFAULT NULL
)
LANGUAGE plpgsql
AS $$
BEGIN
  UPDATE providers
  SET avg_rating = p_avg_rating
  WHERE u_id = p_provider_id;
END;
$$;
