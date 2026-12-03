-- ============================================================
-- The Black Cross — ElevenLabs 키 넣기 (AI 음성 기능)
-- ⚠️ 이 파일에 실제 키를 적어서 GitHub에 올리지 마세요. 저장소는 누구나 볼 수 있어요.
--    아래 한 줄을 복사해 Supabase SQL Editor에 붙여 넣고, 거기서 키를 바꾼 다음 Run 하세요.
-- 키는 elevenlabs.io → Developers → API Keys 에서 만들어요 (Text to Speech 권한만 켜도 돼요).
-- 키를 바꿀 때도 이것만 다시 실행하면 돼요. 끄려면 키 대신 null 을 넣으세요.
-- ============================================================

update public.settings set eleven_key = '여기에-ElevenLabs-키를-적으세요' where id = 1;

-- (선택) 고를 수 있는 목소리 목록 바꾸기 (eleven_voice_names·eleven_voice_previews 도 같은 순서로 맞춰 주세요): 0번 = 첫 번째 화자, 1번 = 두 번째 화자 … 순서대로 써요. 지금은 Velora(여)·Hanif(남)
--   (인도네시아어, 유료 플랜 필요 — 무료 플랜이면 Sarah·Roger로 대신 만들어요). 목소리 ID는 elevenlabs.io 보이스 라이브러리에서 복사해요.
-- update public.settings set eleven_voices = array['목소리ID1', '목소리ID2'] where id = 1;
-- (선택) 모델 바꾸기: 비워 두면 eleven_flash_v2_5 (빠르고 크레딧을 덜 써요). 더 자연스럽게: eleven_multilingual_v2
-- update public.settings set eleven_model = 'eleven_multilingual_v2' where id = 1;
