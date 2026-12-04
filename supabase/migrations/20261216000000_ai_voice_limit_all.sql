-- AI 음성 하루 한도: 사람마다 하루 300번·5000자, 모두 합쳐 하루 10000자까지 (크레딧을 며칠 만에 다 쓰지 않게).
-- 모두 합친 한도를 넘으면 'too_many_all'. 한 번에 300자인 건 그대로예요. 예전 한도(20261215000000)를 낮춰요. 그 밖에는 20261211000000_ai_voice_detail.sql 과 같아요.
-- 여러 번 실행해도 안전해요.

create or replace function public.tts_ai(p_token text, p_text text, p_voice int default 0, p_lang text default 'id') returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v uuid := naskah_acct(p_token);
  t text := trim(coalesce(p_text, ''));
  lang text := lower(coalesce(p_lang, 'id'));
  base text[] := array['EXAVITQu4vr4xnSDxMaL', 'CwhRBWXzGAHq8TQ4Fs17'];
  k text; model text; voices text[]; vid text; body jsonb; ds text;
  st int; resp text; j jsonb; audio text; used_n int; used_c int; fb boolean := false; why text;
begin
  if v is null then return jsonb_build_object('error', 'auth'); end if;
  if t = '' or char_length(t) > 300 then return jsonb_build_object('error', 'bad_text'); end if;
  if lang !~ '^[a-z]{2,3}$' then lang := 'id'; end if;
  select count(*), coalesce(sum(chars), 0) into used_n, used_c from tts_uses where account_id = v and at > now() - interval '1 day';
  if used_n >= 300 or used_c + char_length(t) > 5000 then return jsonb_build_object('error', 'too_many'); end if;
  if (select coalesce(sum(chars), 0) from tts_uses where at > now() - interval '1 day') + char_length(t) > 10000 then
    return jsonb_build_object('error', 'too_many_all');
  end if;
  select nullif(trim(eleven_key), ''), nullif(trim(eleven_model), ''), eleven_voices into k, model, voices from settings where id = 1;
  if k is null then return jsonb_build_object('error', 'not_configured'); end if;
  model := coalesce(model, 'eleven_flash_v2_5');
  if coalesce(array_length(voices, 1), 0) = 0 then voices := array['GmkWJneRwj7Dm7KM5NPf']; end if;
  vid := voices[(abs(coalesce(p_voice, 0)) % array_length(voices, 1)) + 1];
  if vid is null or vid !~ '^[A-Za-z0-9]{10,40}$' then return jsonb_build_object('error', 'bad_voice'); end if;
  body := jsonb_build_object('text', t, 'model_id', model);
  if model ~ '(flash|turbo)_v2_5|_v3' then body := body || jsonb_build_object('language_code', lang); end if;
  begin
    perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');
  exception when others then null;
  end;
  for attempt in 1..2 loop
    begin
      select h.status, h.content into st, resp from extensions.http((
        'POST', 'https://api.elevenlabs.io/v1/text-to-speech/' || vid || '/with-timestamps?output_format=mp3_44100_64',
        array[extensions.http_header('xi-api-key', k)],
        'application/json',
        body::text
      )::extensions.http_request) h;
    exception when others then
      return jsonb_build_object('error', 'ai_error', 'detail', left(replace(sqlerrm, coalesce(k, '~'), '***'), 80));
    end;
    begin j := resp::jsonb; exception when others then j := null; end;
    ds := coalesce(j #>> '{detail,status}', j #>> '{detail,code}', '');
    -- a voice this plan cannot use (library voice on the free plan, removed voice): try the base voice once
    exit when st = 200 or attempt = 2 or ds = 'quota_exceeded'
      or not (st in (402, 403, 404) or ds ~* '(paid|plan|subscri|free_user|not_allowed|voice_not_found|voice_limit|library)');
    fb := true;
    why := left(coalesce(nullif(ds, ''), j #>> '{detail,message}', st::text), 80);
    vid := base[(abs(coalesce(p_voice, 0)) % 2) + 1];
  end loop;
  if st is distinct from 200 then
    return jsonb_build_object('error',
      case when ds = 'quota_exceeded' then 'ai_quota'
           when st = 401 and ds in ('invalid_api_key', 'missing_permissions', '') then 'bad_key'
           when st = 429 then 'ai_busy'
           else 'ai_error' end,
      'status', st, 'detail', left(coalesce(nullif(ds, ''), j #>> '{detail,message}', ''), 80));
  end if;
  audio := j ->> 'audio_base64';
  if audio is null or audio = '' then return jsonb_build_object('error', 'ai_error'); end if;
  insert into tts_uses (account_id, chars) values (v, char_length(t));
  delete from tts_uses where at < now() - interval '2 days';
  return jsonb_build_object('ok', true, 'audio', audio, 'mime', 'audio/mpeg', 'fallback', fb, 'why', why);
end $$;

create index if not exists tts_uses_at_idx on public.tts_uses (at);

revoke all on function public.tts_ai(text, text, int, text) from public;
grant execute on function public.tts_ai(text, text, int, text) to anon, authenticated;

notify pgrst, 'reload schema';
