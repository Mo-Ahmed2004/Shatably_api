-- AlterTable
ALTER TABLE "payments" ADD COLUMN "paid_at" TIMESTAMP(3);

-- Both routines place a payment in time by COALESCE(paid_at, created_at): the date it was verified or,
-- when there is none (not paid yet, or verified before this migration), the date the milestone was confirmed.

-- Month-by-month revenue. A function, because it returns many rows.
CREATE OR REPLACE FUNCTION get_monthly_revenue(p_from timestamp, p_to timestamp)
RETURNS TABLE (month text, completed_payments integer, collected numeric, revenue numeric)
LANGUAGE sql STABLE
AS $$
  WITH paid AS (
    SELECT date_trunc('month', COALESCE(p.paid_at, p.created_at)) AS paid_month,
           m.amount,
           round(m.amount * p.fee_percent / 100, 2) AS fee
    FROM payments p
    JOIN milestones m ON m.m_id = p.milestone_id
    WHERE p.status = 'COMPLETED'
      AND (p_from IS NULL OR COALESCE(p.paid_at, p.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(p.paid_at, p.created_at) <= p_to)
  ),
  months AS (
    SELECT generate_series(
      date_trunc('month', COALESCE(p_from, (SELECT min(paid_month) FROM paid))),
      date_trunc('month', LEAST(p_to, now() AT TIME ZONE 'UTC')),
      interval '1 month'
    ) AS month_start
  )
  SELECT to_char(months.month_start, 'YYYY-MM'),
         count(paid.paid_month)::integer,
         COALESCE(sum(paid.amount + paid.fee), 0),
         COALESCE(sum(paid.fee), 0)
  FROM months
  LEFT JOIN paid ON paid.paid_month = months.month_start
  GROUP BY months.month_start
  ORDER BY months.month_start;
$$;

-- Totals and averages. A procedure, because it returns a single row (its INOUT parameters).
CREATE OR REPLACE PROCEDURE get_financial_summary(
  IN p_from timestamp,
  IN p_to timestamp,
  INOUT total_collected numeric DEFAULT NULL,
  INOUT total_provider_payouts numeric DEFAULT NULL,
  INOUT total_revenue numeric DEFAULT NULL,
  INOUT outstanding_revenue numeric DEFAULT NULL,
  INOUT avg_revenue_per_milestone numeric DEFAULT NULL,
  INOUT avg_revenue_per_contract numeric DEFAULT NULL,
  INOUT avg_revenue_per_month numeric DEFAULT NULL,
  INOUT avg_contract_value numeric DEFAULT NULL
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_milestones integer;
  v_contracts integer;
  v_months integer;
BEGIN
  SELECT COALESCE(sum(x.amount) FILTER (WHERE x.status = 'COMPLETED'), 0),
         COALESCE(sum(x.fee) FILTER (WHERE x.status = 'COMPLETED'), 0),
         COALESCE(sum(x.fee) FILTER (WHERE x.status <> 'COMPLETED'), 0),
         count(*) FILTER (WHERE x.status = 'COMPLETED'),
         count(DISTINCT x.app_id) FILTER (WHERE x.status = 'COMPLETED')
  INTO total_provider_payouts, total_revenue, outstanding_revenue, v_milestones, v_contracts
  FROM (
    SELECT p.status, m.app_id, m.amount, round(m.amount * p.fee_percent / 100, 2) AS fee
    FROM payments p
    JOIN milestones m ON m.m_id = p.milestone_id
    WHERE (p_from IS NULL OR COALESCE(p.paid_at, p.created_at) >= p_from)
      AND (p_to IS NULL OR COALESCE(p.paid_at, p.created_at) <= p_to)
  ) x;

  SELECT count(*) INTO v_months FROM get_monthly_revenue(p_from, p_to);

  SELECT round(avg(a.bid), 2) INTO avg_contract_value
  FROM contracts c
  JOIN job_applications a ON a.app_id = c.app_id
  WHERE (p_from IS NULL OR c.created_at >= p_from)
    AND (p_to IS NULL OR c.created_at <= p_to);

  total_collected := total_provider_payouts + total_revenue;

  -- NULLIF: an average with nothing to divide by is NULL instead of a division error
  avg_revenue_per_milestone := round(total_revenue / NULLIF(v_milestones, 0), 2);
  avg_revenue_per_contract := round(total_revenue / NULLIF(v_contracts, 0), 2);
  avg_revenue_per_month := round(total_revenue / NULLIF(v_months, 0), 2);
END;
$$;
