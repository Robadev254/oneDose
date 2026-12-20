UPDATE role
SET permissions = permissions
    || CASE WHEN permissions ? 'registration' THEN '[]'::jsonb ELSE '["registration"]'::jsonb END
    || CASE WHEN permissions ? 'scheduling' THEN '[]'::jsonb ELSE '["scheduling"]'::jsonb END
WHERE code = 'admin';
