// All AI consumers of research (alias r) must respect the current permission
// of every edition of an SBH URL, even when reading a historical cutoff.
export const allowedNews = `r.model_allowed AND (r.id NOT LIKE 'SBH-%' OR NOT EXISTS (
  SELECT 1 FROM research withdrawn WHERE withdrawn.id LIKE 'SBH-%'
    AND withdrawn.source_url=r.source_url AND NOT withdrawn.model_allowed))`;
