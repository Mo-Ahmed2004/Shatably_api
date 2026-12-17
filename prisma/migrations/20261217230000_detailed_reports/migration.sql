-- Detailed statistical reports for the admin dashboard (GET /api/v1/admin/reports/:type).
-- Both are PostgreSQL functions because they return a table of grouped, sortable rows.

-- 1. Trade Demand & Pricing Report (grouped by trade across 4 tables)
CREATE OR REPLACE FUNCTION get_trade_report(
  p_from timestamp DEFAULT NULL,
  p_to timestamp DEFAULT NULL,
  p_sort_by text DEFAULT 'total_posts',
  p_order text DEFAULT 'desc'
)
RETURNS TABLE (
  trade text,
  total_posts integer,
  total_applications integer,
  total_contracts integer,
  min_budget numeric,
  max_budget numeric,
  avg_bid numeric
)
LANGUAGE sql STABLE
AS $$
  WITH aggregated AS (
    SELECT
      jpt.type::text AS trade,
      count(DISTINCT jp.post_id)::integer AS total_posts,
      count(DISTINCT ja.app_id)::integer AS total_applications,
      count(DISTINCT c.c_id)::integer AS total_contracts,
      min(jp.budget) AS min_budget,
      max(jp.budget) AS max_budget,
      round(avg(ja.bid), 2) AS avg_bid
    FROM job_post_trades jpt
    JOIN job_posts jp ON jp.post_id = jpt.post_id
    LEFT JOIN job_applications ja ON ja.post_id = jp.post_id
    LEFT JOIN contracts c ON c.app_id = ja.app_id
    WHERE (p_from IS NULL OR jp.created_at >= p_from)
      AND (p_to IS NULL OR jp.created_at <= p_to)
    GROUP BY jpt.type
  )
  SELECT
    r.trade,
    r.total_posts,
    r.total_applications,
    r.total_contracts,
    r.min_budget,
    r.max_budget,
    r.avg_bid
  FROM aggregated r
  ORDER BY
    CASE WHEN lower(COALESCE(p_order, 'desc')) = 'asc' AND p_sort_by = 'trade' THEN r.trade END ASC NULLS LAST,
    CASE WHEN lower(COALESCE(p_order, 'desc')) <> 'asc' AND p_sort_by = 'trade' THEN r.trade END DESC NULLS LAST,
    CASE WHEN lower(COALESCE(p_order, 'desc')) = 'asc' THEN
      CASE p_sort_by
        WHEN 'trade' THEN NULL
        WHEN 'total_posts' THEN r.total_posts::numeric
        WHEN 'total_applications' THEN r.total_applications::numeric
        WHEN 'total_contracts' THEN r.total_contracts::numeric
        WHEN 'min_budget' THEN r.min_budget
        WHEN 'max_budget' THEN r.max_budget
        WHEN 'avg_bid' THEN r.avg_bid
        ELSE r.total_posts::numeric
      END
    END ASC NULLS LAST,
    CASE WHEN lower(COALESCE(p_order, 'desc')) <> 'asc' THEN
      CASE p_sort_by
        WHEN 'trade' THEN NULL
        WHEN 'total_posts' THEN r.total_posts::numeric
        WHEN 'total_applications' THEN r.total_applications::numeric
        WHEN 'total_contracts' THEN r.total_contracts::numeric
        WHEN 'min_budget' THEN r.min_budget
        WHEN 'max_budget' THEN r.max_budget
        WHEN 'avg_bid' THEN r.avg_bid
        ELSE r.total_posts::numeric
      END
    END DESC NULLS LAST,
    r.trade ASC;
$$;

-- 2. Provider Win & Completion Rate Report (grouped by provider across 5 tables; no UUID exposed)
CREATE OR REPLACE FUNCTION get_provider_performance_report(
  p_from timestamp DEFAULT NULL,
  p_to timestamp DEFAULT NULL,
  p_sort_by text DEFAULT 'accepted_applications',
  p_order text DEFAULT 'desc'
)
RETURNS TABLE (
  provider_name text,
  city text,
  avg_rating numeric,
  total_applications integer,
  accepted_applications integer,
  win_rate_pct numeric,
  completion_rate_pct numeric,
  avg_accepted_bid numeric
)
LANGUAGE sql STABLE
AS $$
  WITH aggregated AS (
    SELECT
      pr.u_id,
      trim(concat_ws(' ', u.fname, u.lname)) AS provider_name,
      u.city,
      pr.avg_rating,
      count(ja.app_id)::integer AS total_applications,
      count(ja.app_id) FILTER (WHERE ja.status = 'ACCEPTED')::integer AS accepted_applications,
      round(
        count(ja.app_id) FILTER (WHERE ja.status = 'ACCEPTED')::numeric * 100
        / NULLIF(count(ja.app_id), 0),
        2
      ) AS win_rate_pct,
      round(
        count(c.c_id) FILTER (WHERE c.status = 'COMPLETED')::numeric * 100
        / NULLIF(count(c.c_id), 0),
        2
      ) AS completion_rate_pct,
      round(avg(ja.bid) FILTER (WHERE ja.status = 'ACCEPTED'), 2) AS avg_accepted_bid
    FROM providers pr
    JOIN users u ON u.u_id = pr.u_id
    JOIN job_applications ja ON ja.provider_id = pr.u_id
    JOIN job_posts jp ON jp.post_id = ja.post_id
    LEFT JOIN contracts c ON c.app_id = ja.app_id
    WHERE (p_from IS NULL OR jp.created_at >= p_from)
      AND (p_to IS NULL OR jp.created_at <= p_to)
    GROUP BY pr.u_id, u.fname, u.lname, u.city, pr.avg_rating
  )
  SELECT
    r.provider_name,
    r.city,
    r.avg_rating,
    r.total_applications,
    r.accepted_applications,
    r.win_rate_pct,
    r.completion_rate_pct,
    r.avg_accepted_bid
  FROM aggregated r
  ORDER BY
    CASE WHEN lower(COALESCE(p_order, 'desc')) = 'asc' THEN
      CASE p_sort_by
        WHEN 'provider_name' THEN lower(r.provider_name)
        WHEN 'city' THEN lower(r.city)
      END
    END ASC NULLS LAST,
    CASE WHEN lower(COALESCE(p_order, 'desc')) <> 'asc' THEN
      CASE p_sort_by
        WHEN 'provider_name' THEN lower(r.provider_name)
        WHEN 'city' THEN lower(r.city)
      END
    END DESC NULLS LAST,
    CASE WHEN lower(COALESCE(p_order, 'desc')) = 'asc' THEN
      CASE p_sort_by
        WHEN 'provider_name' THEN NULL
        WHEN 'city' THEN NULL
        WHEN 'avg_rating' THEN r.avg_rating
        WHEN 'total_applications' THEN r.total_applications::numeric
        WHEN 'accepted_applications' THEN r.accepted_applications::numeric
        WHEN 'win_rate_pct' THEN r.win_rate_pct
        WHEN 'completion_rate_pct' THEN r.completion_rate_pct
        WHEN 'avg_accepted_bid' THEN r.avg_accepted_bid
        ELSE r.accepted_applications::numeric
      END
    END ASC NULLS LAST,
    CASE WHEN lower(COALESCE(p_order, 'desc')) <> 'asc' THEN
      CASE p_sort_by
        WHEN 'provider_name' THEN NULL
        WHEN 'city' THEN NULL
        WHEN 'avg_rating' THEN r.avg_rating
        WHEN 'total_applications' THEN r.total_applications::numeric
        WHEN 'accepted_applications' THEN r.accepted_applications::numeric
        WHEN 'win_rate_pct' THEN r.win_rate_pct
        WHEN 'completion_rate_pct' THEN r.completion_rate_pct
        WHEN 'avg_accepted_bid' THEN r.avg_accepted_bid
        ELSE r.accepted_applications::numeric
      END
    END DESC NULLS LAST,
    lower(r.provider_name) ASC,
    r.u_id ASC;
$$;
