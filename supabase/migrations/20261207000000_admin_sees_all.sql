-- 관리자 모드(관리자 키 + 로그인)에서는 모든 공간의 모든 세트·폴더가 보여요.
--  - 다른 사람의 비공개·일부 공개 세트와 폴더, 휴지통에 있는 세트까지 포함해요.
--  - 관리자가 아니면 지금과 똑같아요 (멤버 규칙 + 모든 공간의 전체 공개).
--  - list_sets / list_folders 에 p_admin 을 더했어요. 예전 모양(p_admin 없는 것)은 지워서 호출이 헷갈리지 않게 해요.
-- 여러 번 실행해도 안전해요.

drop function if exists public.list_sets(text, text[]);
drop function if exists public.list_folders(text, text[]);

create or replace function public.list_sets(p_token text default null, p_codes text[] default null, p_admin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := naskah_acct(p_token);
        adm boolean := v is not null and p_admin is not null and naskah_is_admin_key(p_admin);
begin
  return coalesce((
    select jsonb_agg((to_jsonb(s) - 'owner_hash') || jsonb_build_object(
        'author_name', a.name,
        'shared_with_me', v is not null and s.owner_id is distinct from v and coalesce(f.visibility, s.visibility) = 'partial' and naskah_member(s.space_id, v),
        'share_count', case when v is not null and (s.owner_id = v or adm) then (select count(*) from shares h where h.set_id = s.id) else null end
      ) order by s.updated_at desc)
    from (select * from sets x
           where adm or coalesce(naskah_visible(x, v), false) or naskah_public_set(x)
           order by updated_at desc limit 5000) s
    left join accounts a on a.id = s.owner_id
    left join folders f on f.id = s.folder_id
  ), '[]'::jsonb);
end $$;

create or replace function public.list_folders(p_token text default null, p_codes text[] default null, p_admin text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v uuid := naskah_acct(p_token);
        adm boolean := v is not null and p_admin is not null and naskah_is_admin_key(p_admin);
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', f.id, 'title', f.title, 'visibility', f.visibility, 'owner_id', f.owner_id, 'owner_name', a.name, 'space_id', f.space_id,
        'kind', f.kind,
        'shared_with_me', v is not null and f.owner_id <> v and f.visibility = 'partial' and naskah_member(f.space_id, v),
        'share_count', case when v is not null and f.owner_id = v then (select count(*) from folder_shares h where h.folder_id = f.id) else null end,
        'created_at', f.created_at, 'updated_at', f.updated_at
      ) order by f.created_at)
    from folders f left join accounts a on a.id = f.owner_id
    where adm or coalesce(naskah_folder_visible(f, v), false) or f.visibility = 'public'
  ), '[]'::jsonb);
end $$;

do $$
declare f text;
begin
  foreach f in array array['list_sets(text, text[], text)', 'list_folders(text, text[], text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;

notify pgrst, 'reload schema';
