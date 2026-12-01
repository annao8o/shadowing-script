-- AI 음성 (ElevenLabs): 멘트 하나를 ElevenLabs로 읽혀서 mp3(base64)로 돌려줘요.
--  - 받은 소리는 화면이 audio 버킷에 올리고 그 멘트의 '따로 녹음'(segs[i].clip, ai 표시)으로 붙여요.
--  - ElevenLabs 키는 settings.eleven_key 에만 있어요. 사이트 주인이 elevenlabs-settings.sql 로 직접 넣고,
--    어떤 함수도 키를 돌려주지 않아요.
--  - 로그인한 사람만, 한 번에 300자, 사람마다 하루 300번·4000자까지 (무료 크레딧을 한 사람이 다 쓰지 않게).
--  - 목소리는 번호(p_voice)로 골라요: settings.eleven_voices 의 목록 (비어 있으면 기본: 0 = Sarah, 1 = Roger).
--    모델은 settings.eleven_model (비어 있으면 eleven_flash_v2_5).
-- 여러 번 실행해도 안전해요.

alter table public.settings add column if not exists eleven_key text;
alter table public.settings add column if not exists eleven_model text;
alter table public.settings add column if not exists eleven_voices text[];

create table if not exists public.tts_uses (
  account_id uuid not null references public.accounts(id) on delete cascade,
  at timestamptz not null default now(),
  chars int not null
);
create index if not exists tts_uses_acct_at_idx on public.tts_uses (account_id, at);
alter table public.tts_uses enable row level security;
revoke all on public.tts_uses from anon, authenticated;

create or replace function public.tts_ai(p_token text, p_text text, p_voice int default 0, p_lang text default 'id') returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v uuid := naskah_acct(p_token);
  t text := trim(coalesce(p_text, ''));
  lang text := lower(coalesce(p_lang, 'id'));
  k text; model text; voices text[]; vid text; body jsonb;
  st int; resp text; j jsonb; audio text; used_n int; used_c int;
begin
  if v is null then return jsonb_build_object('error', 'auth'); end if;
  if t = '' or char_length(t) > 300 then return jsonb_build_object('error', 'bad_text'); end if;
  if lang !~ '^[a-z]{2,3}$' then lang := 'id'; end if;
  select count(*), coalesce(sum(chars), 0) into used_n, used_c from tts_uses where account_id = v and at > now() - interval '1 day';
  if used_n >= 300 or used_c + char_length(t) > 4000 then return jsonb_build_object('error', 'too_many'); end if;
  select nullif(trim(eleven_key), ''), nullif(trim(eleven_model), ''), eleven_voices into k, model, voices from settings where id = 1;
  if k is null then return jsonb_build_object('error', 'not_configured'); end if;
  model := coalesce(model, 'eleven_flash_v2_5');
  if coalesce(array_length(voices, 1), 0) = 0 then voices := array['EXAVITQu4vr4xnSDxMaL', 'CwhRBWXzGAHq8TQ4Fs17']; end if;
  vid := voices[(abs(coalesce(p_voice, 0)) % array_length(voices, 1)) + 1];
  if vid is null or vid !~ '^[A-Za-z0-9]{10,40}$' then return jsonb_build_object('error', 'bad_voice'); end if;
  body := jsonb_build_object('text', t, 'model_id', model);
  if model ~ '(flash|turbo)_v2_5|_v3' then body := body || jsonb_build_object('language_code', lang); end if;
  begin
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');
  exception when others then null;
  end;
  begin
    select h.status, h.content into st, resp from extensions.http((
      'POST', 'https://api.elevenlabs.io/v1/text-to-speech/' || vid || '/with-timestamps?output_format=mp3_44100_64',
      array[extensions.http_header('xi-api-key', k)],
      'application/json',
      body::text
    )::extensions.http_request) h;
  exception when others then
    return jsonb_build_object('error', 'ai_error');
  end;
  begin j := resp::jsonb; exception when others then j := null; end;
  if st is distinct from 200 then
    return jsonb_build_object('error',
      case when coalesce(j #>> '{detail,status}', '') = 'quota_exceeded' then 'ai_quota'
           when st = 401 and coalesce(j #>> '{detail,status}', '') in ('invalid_api_key', 'missing_permissions', '') then 'bad_key'
           when st = 429 then 'ai_busy'
           else 'ai_error' end,
      'status', st, 'detail', left(coalesce(j #>> '{detail,status}', j #>> '{detail,message}', ''), 80));
  end if;
  audio := j ->> 'audio_base64';
  if audio is null or audio = '' then return jsonb_build_object('error', 'ai_error'); end if;
  insert into tts_uses (account_id, chars) values (v, char_length(t));
  delete from tts_uses where at < now() - interval '2 days';
  return jsonb_build_object('ok', true, 'audio', audio, 'mime', 'audio/mpeg');
end $$;

revoke all on function public.tts_ai(text, text, int, text) from public;
grant execute on function public.tts_ai(text, text, int, text) to anon, authenticated;

notify pgrst, 'reload schema';
