-- AI 음성 목소리 고르기: 고를 수 있는 목소리 6개(인도네시아어 원어민, 여 3·남 3)와 대본마다 화자별 목소리.
--  - settings.eleven_voices(목소리 ID), eleven_voice_names(보여 줄 이름), eleven_voice_previews(미리 듣기 mp3)는 같은 순서예요.
--    짝수 번호는 여성, 홀수 번호는 남성이라, 유료 플랜이 아니어서 거절되면 기본 목소리 Sarah(여)·Roger(남)로 대신해요.
--  - ai_voices(): 번호·이름·미리 듣기 주소만 돌려줘요 (키는 돌려주지 않아요). 누구나 부를 수 있어요.
--  - sets.voices: 대본마다 {"화자 이름": 목소리 번호} ("" = 화자 없는 멘트). update_set 으로 바꿔요.
-- 여러 번 실행해도 안전해요.

alter table public.sets add column if not exists voices jsonb;
alter table public.settings add column if not exists eleven_voice_names text[];
alter table public.settings add column if not exists eleven_voice_previews text[];

update public.settings set
  eleven_voices = array['TrU3igk19A4aIUi2GAA2', 'z74Ral4W13U7aC4c0rKy', 'yAPFcApIW5eOPVEBGMru', 'QyA8e1kNBFg3cIlYmwLn', 'fUesUKVrbYRcEnWoLXet', 'Aw7qttNp8aSAczVs9nwb'],
  eleven_voice_names = array['Velora (여)', 'Hanif (남)', 'Adista (여)', 'Rafandra (남)', 'Nesah (여)', 'Angga (남)'],
  eleven_voice_previews = array['https://storage.googleapis.com/eleven-public-prod/database/workspace/cda50ba1d4c2498094bb18d37aa67e4a/voices/TrU3igk19A4aIUi2GAA2/c331ce03-d68f-4213-884b-83f781aa1dcd.mp3', 'https://storage.googleapis.com/eleven-public-prod/database/workspace/e37a06a0dd374290864c64ea4697dec1/voices/z74Ral4W13U7aC4c0rKy/88c30bb1-ef90-4296-a3fd-b47b9f161cdf.mp3', 'https://storage.googleapis.com/eleven-public-prod/database/workspace/e867410ed76b4ab1a59af064a1ad2ac8/voices/yAPFcApIW5eOPVEBGMru/d00e903b-c6f5-47a4-835c-4136d1d752b3.mp3', 'https://storage.googleapis.com/eleven-public-prod/database/workspace/9e1410aa839d439392c25904089d29d1/voices/QyA8e1kNBFg3cIlYmwLn/BmOlkNUL6wdK9Kc6arlH.mp3', 'https://storage.googleapis.com/eleven-public-prod/database/user/G5BYfUXniPdWYszkbicetG4BWJ62/voices/fUesUKVrbYRcEnWoLXet/GFRVgUJ2FEXBejHBsd27.mp3', 'https://storage.googleapis.com/eleven-public-prod/database/workspace/b2e62b6367014ff19107205ba411b2b9/voices/Aw7qttNp8aSAczVs9nwb/e025c394-1997-40f0-b215-05b60d38f629.mp3']
where id = 1;

create or replace function public.ai_voices() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_agg(jsonb_build_object('i', g.i - 1, 'name', coalesce(s.eleven_voice_names[g.i], '목소리 ' || g.i), 'preview', s.eleven_voice_previews[g.i]) order by g.i)
    from settings s, generate_subscripts(s.eleven_voices, 1) as g(i) where s.id = 1
  ), '[]'::jsonb)
$$;

create or replace function public.update_set(p_id uuid, p_token text, p jsonb, p_admin text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not naskah_can(p_id, p_token, p_admin) then raise exception 'forbidden'; end if;
  if pg_column_size(p) > 600000 then raise exception 'too_big'; end if;
  if p ? 'script' and (length(coalesce(p->>'script', '')) = 0 or length(p->>'script') > 60000) then raise exception 'bad_script'; end if;
  if p ? 'folder_id' and p->>'folder_id' is not null and not exists (
       select 1 from folders f join sets s on s.owner_id = f.owner_id and s.space_id is not distinct from f.space_id
        where s.id = p_id and f.id::text = p->>'folder_id') then raise exception 'bad_folder'; end if;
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

revoke all on function public.ai_voices() from public;
grant execute on function public.ai_voices() to anon, authenticated;
revoke all on function public.update_set(uuid, text, jsonb, text) from public;
grant execute on function public.update_set(uuid, text, jsonb, text) to anon, authenticated;

notify pgrst, 'reload schema';
