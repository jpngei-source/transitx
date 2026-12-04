-- Private storage for verification documents (Supabase Storage).
-- Path convention: <user_id>/<submission_id>/<document_type>.<ext>
-- Files are never public; the app and admin site read them through short-lived signed URLs.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('verification-documents', 'verification-documents', false, 10485760,
        array['image/jpeg', 'image/png', 'image/heic', 'application/pdf'])
on conflict (id) do nothing;

create policy "Users upload own verification files"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'verification-documents' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "Users and reviewers read verification files"
  on storage.objects for select to authenticated
  using (bucket_id = 'verification-documents'
         and ((storage.foldername(name))[1] = auth.uid()::text or public.is_reviewer()));

create policy "Users delete own verification files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'verification-documents' and (storage.foldername(name))[1] = auth.uid()::text);
