-- profile.location-search: each Profile's target location buckets become
-- Places. The named buckets map as settled; any other bucket is a city
-- slug (from a Setup Interview proposal), which becomes the most populous
-- city or country of that name; a slug with none is dropped.
-- target_locations stays for the previous release and is dropped later.
UPDATE "profiles" AS p
SET "target_places" = coalesce((
	SELECT array_agg(m."place_id" ORDER BY m."ord")
	FROM (
		SELECT DISTINCT ON (resolved."place_id") resolved."place_id", resolved."ord"
		FROM (
			SELECT t."ord", coalesce(
				CASE t."bucket"
					WHEN 'london' THEN 'city:2643743'
					WHEN 'remote_global' THEN 'remote:any'
					WHEN 'remote_us' THEN 'remote:US'
					WHEN 'remote_uk' THEN 'remote:GB'
					WHEN 'remote_eu' THEN 'remote:EU'
					WHEN 'remote_emea' THEN 'remote:EMEA'
					WHEN 'remote_apac' THEN 'remote:APAC'
				END,
				(
					SELECT pl."id"
					FROM "place_names" n
					JOIN "places" pl ON pl."id" = n."place_id"
					WHERE n."key" = replace(t."bucket", '-', ' ')
						AND pl."kind" IN ('city', 'country')
					ORDER BY pl."population" DESC, pl."id"
					LIMIT 1
				)
			) AS "place_id"
			FROM unnest(p."target_locations") WITH ORDINALITY AS t("bucket", "ord")
		) AS resolved
		WHERE resolved."place_id" IS NOT NULL
		ORDER BY resolved."place_id", resolved."ord"
	) AS m
), '{}'::text[]),
	"updated_at" = now()
WHERE cardinality(p."target_locations") > 0;
