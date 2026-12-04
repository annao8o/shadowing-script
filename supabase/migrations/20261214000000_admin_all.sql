-- 관리자 모드에서는 남의 것도 다 고칠 수 있게:
--  - update_set: 관리자 키가 있으면 대본을 같은 공간의 아무 폴더에 넣을 수 있어요 (평소엔 대본 주인의 폴더만).
--  - save_folder / delete_folder / get_folder_shares / set_folder_kind: p_admin 을 받아서 남의 폴더도 고치고 지워요.
--    (예전 함수는 이름이 같고 인자가 하나 적어서 지우고 새로 만들어요.)

create or replace function public.update_set(p_id uuid, p_token text, p jsonb, p_admin text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not naskah_can(p_id, p_token, p_admin) then raise exception 'forbidden'; end if;
  if pg_column_size(p) > 600000 then raise exception 'too_big'; end if;
  if p ? 'script' and (length(coalesce(p->>'script', '')) = 0 or length(p->>'script') > 60000) then raise exception 'bad_script'; end if;
  if p ? 'folder_id' and p->>'folder_id' is not null and not exists (
       select 1 from folders f join sets s on s.space_id is not distinct from f.space_id
        where s.id = p_id and f.id::text = p->>'folder_id'
          and (s.owner_id = f.owner_id or naskah_is_admin_key(p_admin))) then raise exception 'bad_folder'; end if;
  update sets set
    title = case when p ? 'title' then left(coalesce(nullif(p->>'title', ''), title), 100) else title end,
    lang = case when p ? 'lang' then naskah_lang(p->>'lang') else lang end,
    script = case when p ? 'script' then p->>'script' else script end,
    mode = case when p ? 'mode' then (case when p->>'mode' in ('auto', 'line', 'sentence') then p->>'mode' else 'auto' end) else mode end,
    tts = case when p ? 'tts' then coalesce(p->>'tts', 'false') = 'true' else tts end,
    dur = case when p ? 'dur' then (case when jsonb_typeof(p->'dur') = 'number' then (p->>'dur')::real end) else dur end,
    name = case when p ? 'name' then left(p->>'name', 200) else name end,
    audio_path = case when p ? 'audio_path' then left(p->>'audio_path', 200) else audio_path end,
    audio_mime = case when p ? 'audio_mime' then left(p->>'audio_mime', 60) else audio_mime end,
    folder_id = case when p ? 'folder_id' then (p->>'folder_id')::uuid else folder_id end,
    segs = case when p ? 'segs' and jsonb_typeof(p->'segs') = 'array' then p->'segs' else segs end,
    spk = case when p ? 'spk' and jsonb_typeof(p->'spk') = 'array' then p->'spk' else spk end,
    pr = case when p ? 'pr' and jsonb_typeof(p->'pr') = 'array' then p->'pr' else pr end,
    voices = case when p ? 'voices' then (case when jsonb_typeof(p->'voices') = 'object' and pg_column_size(p->'voices') < 4000 then p->'voices' else voices end) else voices end,
    deleted_at = case when p ? 'deleted' then (case when p->>'deleted' = 'true' then now() else null end) else deleted_at end,
    updated_at = case when p ? 'deleted' then updated_at else now() end
  where id = p_id;
end $$;
revoke all on function public.update_set(uuid, text, jsonb, text) from public;
grant execute on function public.update_set(uuid, text, jsonb, text) to anon, authenticated;

drop function if exists public.save_folder(text, uuid, text, text, uuid[], uuid);
create or replace function public.save_folder(p_token text, p_id uuid, p_title text, p_visibility text, p_users uuid[] default null, p_space uuid default null, p_admin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := naskah_acct(p_token); v_id uuid := p_id; v_space uuid := p_space; v_owner uuid := v;
        v_title text := left(trim(coalesce(p_title, '')), 80);
begin
  if v is null then return jsonb_build_object('error', 'auth'); end if;
  if v_title = '' then return jsonb_build_object('error', 'bad_title'); end if;
  if p_visibility not in ('public', 'partial', 'private') then return jsonb_build_object('error', 'bad_visibility'); end if;
  if v_id is null then
    if not naskah_member(v_space, v) then return jsonb_build_object('error', 'no_space'); end if;
    if (select count(*) from folders where owner_id = v) >= 200 then return jsonb_build_object('error', 'full'); end if;
    insert into folders (owner_id, title, visibility, space_id) values (v, v_title, p_visibility, v_space) returning id into v_id;
  else
    update folders set title = v_title, visibility = p_visibility, updated_at = now()
     where id = v_id and (owner_id = v or naskah_is_admin_key(p_admin)) returning space_id, owner_id into v_space, v_owner;
    if not found then return jsonb_build_object('error', 'forbidden'); end if;
  end if;
  if p_visibility = 'partial' then
    delete from folder_shares where folder_id = v_id and not (account_id = any (coalesce(p_users, '{}')));
    insert into folder_shares (folder_id, account_id)
    select v_id, a.id from accounts a where a.id = any (coalesce(p_users, '{}')) and a.id <> v_owner and naskah_member(v_space, a.id)
    on conflict do nothing;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;
revoke all on function public.save_folder(text, uuid, text, text, uuid[], uuid, text) from public;
grant execute on function public.save_folder(text, uuid, text, text, uuid[], uuid, text) to anon, authenticated;

drop function if exists public.delete_folder(text, uuid);
create or replace function public.delete_folder(p_token text, p_id uuid, p_admin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := naskah_acct(p_token); f folders;
begin
  if v is null then return jsonb_build_object('error', 'auth'); end if;
  select * into f from folders where id = p_id and (owner_id = v or naskah_is_admin_key(p_admin));
  if not found then return jsonb_build_object('error', 'forbidden'); end if;
  if f.visibility = 'partial' then
    insert into shares (set_id, account_id, status, created_at, responded_at)
    select s.id, h.account_id, h.status, h.created_at, h.responded_at
      from sets s join folder_shares h on h.folder_id = f.id
     where s.folder_id = f.id and h.account_id is distinct from s.owner_id
    on conflict (set_id, account_id) do update set status = excluded.status, responded_at = excluded.responded_at;
  end if;
  update sets set visibility = f.visibility, folder_id = null where folder_id = f.id;
  delete from folders where id = f.id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.delete_folder(text, uuid, text) from public;
grant execute on function public.delete_folder(text, uuid, text) to anon, authenticated;

drop function if exists public.get_folder_shares(text, uuid);
create or replace function public.get_folder_shares(p_token text, p_id uuid, p_admin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := naskah_acct(p_token);
begin
  if v is null or not exists (select 1 from folders where id = p_id and (owner_id = v or naskah_is_admin_key(p_admin))) then return '[]'::jsonb; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'login', a.login_id, 'name', a.name, 'status', h.status) order by h.created_at)
    from folder_shares h join accounts a on a.id = h.account_id where h.folder_id = p_id), '[]'::jsonb);
end $$;
revoke all on function public.get_folder_shares(text, uuid, text) from public;
grant execute on function public.get_folder_shares(text, uuid, text) to anon, authenticated;

drop function if exists public.set_folder_kind(text, uuid, text);
create or replace function public.set_folder_kind(p_token text, p_id uuid, p_kind text, p_admin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := naskah_acct(p_token);
begin
  if v is null then return jsonb_build_object('error', 'auth'); end if;
  if p_kind not in ('script', 'talk') then return jsonb_build_object('error', 'bad_kind'); end if;
  update folders set kind = p_kind where id = p_id and (owner_id = v or naskah_is_admin_key(p_admin));
  if not found then return jsonb_build_object('error', 'forbidden'); end if;
  update sets set kind = p_kind where folder_id = p_id;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.set_folder_kind(text, uuid, text, text) from public;
grant execute on function public.set_folder_kind(text, uuid, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
