-- Run once in Supabase: SQL Editor, New query, paste, Run.
-- Parents keep adding and reading their own records, but can no longer delete them,
-- or rewrite chats, saved conversations or session notes.
begin;

do $$
declare t text;
begin
  foreach t in array array['chat', 'communications', 'session_notes', 'entries'] loop
    execute format('drop policy if exists own_rows on public.%I', t);
    execute format('drop policy if exists own_read on public.%I', t);
    execute format('drop policy if exists own_add on public.%I', t);
    execute format('create policy own_read on public.%I for select to authenticated using (user_id = auth.uid())', t);
    execute format('create policy own_add on public.%I for insert to authenticated with check (user_id = auth.uid())', t);
  end loop;
end $$;

-- chronology entries can still be corrected from the app
drop policy if exists own_edit on public.entries;
create policy own_edit on public.entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

commit;

-- shows whether edits to chronology entries are being recorded
select trigger_name, event_manipulation, action_timing
from information_schema.triggers
where event_object_schema = 'public' and event_object_table = 'entries';
