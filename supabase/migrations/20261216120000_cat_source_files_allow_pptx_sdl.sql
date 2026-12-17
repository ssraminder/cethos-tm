-- PowerPoint files and SDL packages are supported by the app but were refused by
-- the storage bucket ("mime type ... is not supported"). Adds the two types.
update storage.buckets
set allowed_mime_types = (
  select array_agg(distinct t) from unnest(allowed_mime_types || array[
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip'
  ]) as t
)
where id = 'cat-source-files' and allowed_mime_types is not null;
