-- AI 음성 목소리: 첫 번째 화자(와 화자 없는 멘트) = Velora (여, 인도네시아어), 두 번째 화자 = Hanif (남, 인도네시아어).
-- 세 번째 화자부터는 다시 Velora, Hanif 순서로 돌아가요. 이미 만든 AI 음성은 그대로예요(멘트의 AI 음성 ↻로 다시 만들어요).
-- 둘 다 보이스 라이브러리 목소리라 유료 플랜이 필요해요. 거절되면 기본 목소리(Sarah·Roger)로 대신 만들어요.
-- 다른 목소리로 바꾸려면 elevenlabs-settings.sql 의 (선택) 줄을 SQL Editor에서 실행하세요.
-- 여러 번 실행해도 안전해요.

update public.settings set eleven_voices = array['TrU3igk19A4aIUi2GAA2', 'z74Ral4W13U7aC4c0rKy'] where id = 1;
