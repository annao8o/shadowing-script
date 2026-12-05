# The Black Cross (shadowing-script)

Foreign-language script practice site: a user uploads a script plus one full recording, the page
auto-splits the audio into one clip per line, and people tap lines to listen, repeat and shadow.
UI copy is Korean; the practised language is per set (Indonesian first, others supported).

Hosted as a static page (GitHub Pages). Data lives in Supabase (Postgres + Storage).
There is no build step and no backend code besides the SQL in `supabase/migrations/`.
The repo is connected to Supabase's GitHub integration ("Deploy to production" on `main`): every push to
`main` applies any migration file Supabase hasn't run yet. GitHub Pages serves `index.html` from `main`.
**The repo is public** — never commit the admin key, join code, DB password or any secret key.

## Files

- `index.html` — the whole app: markup, CSS and one script. Edit it directly.
- `supabase/migrations/<YYYYMMDDHHMMSS>_name.sql` — Supabase schema, RPC functions, grants, storage bucket.
  `..._init.sql` is the former `setup.sql`. Supabase runs each file **once**, in name order, so:
  - **Never edit a migration that is already on `main`.** Put every DB change in a new file with a later
    timestamp (e.g. `create or replace function ...` for a changed RPC, `alter table ... add column if not exists`).
  - Keep every migration **idempotent and upgrade-safe** too (projects set up by hand may re-run them).
  - No `create index concurrently` or anything else that can't run inside one transaction.
  - No `supabase/config.toml`: without it the integration only applies migrations and leaves project settings alone.
- `admin-settings.sql` — sets the admin key hash and join code; the owner runs it by hand in SQL Editor and
  never commits real values. Until it runs, the init migration's random placeholder locks sign-up and admin.
- `deepl-settings.sql` — puts the DeepL API key into `settings.deepl_key`; like `admin-settings.sql`, the owner runs it
  by hand and never commits a real key.
- `elevenlabs-settings.sql` — puts the ElevenLabs key into `settings.eleven_key` (optional `eleven_voices`, `eleven_model`);
  run by hand like `deepl-settings.sql`, never commit a real key.
- `README.md` — setup guide for the (non-developer) site owner, in Korean.
- `sw.js`, `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png` — home-screen app + offline. The service worker
  only keeps the page shell, supabase-js and fonts (`naskah-shell-vN`; bump N when `CORE` changes). It never caches
  scripts or recordings: the page saves only what the user picks ("오프라인 저장", see below).
- `tests/e2e_test.py` — Playwright UI test against `tests/mock-supabase.js` (no network needed).
- `tests/db_test.mjs` — runs all migrations (twice) and `admin-settings.sql` in PGlite (in-process Postgres)
  and checks permissions.
- `tests/mock-supabase.js` — in-browser fake of the supabase-js client and every RPC. Keep it in step
  with the migrations when RPCs change.

## Tests

```
npm install                      # PGlite for the DB test
pip install playwright && python -m playwright install chromium
npm test                         # db test, then UI test
```

Run both after any change. Add a check to the matching test for new behaviour.

## Script layout inside index.html

The `<script>` block at the end has these parts, in order (search for the `/* ---------- name` markers):

1. Supabase config `window.NASKAH_CONFIG` (separate small script near the top of `<body>`'s end).
   Placeholders `YOUR-...` mean "not configured" → the app falls back to a browser-only local mode (IndexedDB).
2. `parseScript` / `analyze` / `findGaps` / `segment` — script parsing and audio auto-segmentation
   (silence detection + dynamic programming that matches line lengths to speech segments).
3. `pronounce` — rule-based Indonesian/Malay → Hangul pronunciation, with an exceptions table `PRON_EX`.
4. UI: state objects `S` (current set / playback) and `B` (backend, session, library),
   language table `LANGS`, backend functions (`load`, `addSet`, `patchSet`, `purgeSet`, `getAudio`),
   library, practice view, speakers, playback (audio element or speechSynthesis), waveform canvas (no longer
   shown: `#wave` is now just a one-line loading/error status, the peaks still feed `playEnd`),
   trash, backup/import, sharing (`Picker`, share panel, inbox), account (login/sign-up, my info), start.

## Data model and security (supabase/migrations)

- Tables: `settings` (admin key hash, join code), `accounts` (bcrypt via pgcrypto), `sessions`
  (sha256 of random token), `sets`, `shares` (partial-visibility invites: pending/accepted/declined).
- Spaces (`spaces`, `space_members`; `sets.space_id`, `folders.space_id`): every set and folder lives in one space.
  **Spaces are open (no join codes).** `list_spaces` lists every space to everyone; a signed-in person becomes a member
  by picking one (`join_space(p_token, p_space)`; the client calls it whenever the current space isn't theirs yet).
  Everyone, signed in or not, sees public sets/folders of every space (`naskah_public_set`); members additionally see what
  `naskah_visible`/`naskah_folder_visible` allow and can add sets there. Only the admin key creates or renames spaces
  (`save_space`). The old `join_code` column, `space_code_fails` and the `p_codes` params remain but are unused. Partial sharing and `find_users` stay within members.
- Folders (`folders`, `folder_shares`; `sets.folder_id`): one level, owned by one account. **A set inside a
  folder follows the folder's visibility, not its own** (`naskah_folder_visible`); a set's own `visibility`/`shares`
  only apply when `folder_id` is null. Only the set owner's folders can hold a set (`update_set` checks), except with the admin key: then any folder in the set's space.
  Deleting a folder moves its sets out and copies the folder's visibility and shares onto them.
  Folders exist only in server mode; the browser-only local mode has none.
- **All tables have RLS on and no grants to anon/authenticated.** Every read and write goes through
  `security definer` RPC functions; each public RPC gets an explicit `grant execute ... to anon, authenticated`
  (section 7 of the init migration). A new RPC needs its own `revoke all ... from public` +
  `grant execute ... to anon, authenticated` in the migration that adds it, or the site cannot call it (the project has
  "auto-expose new tables/functions" off).
- Custom auth (not Supabase Auth): `sign_up`, `sign_in`, `sign_out`, `me`, `set_name`, `change_password`,
  `admin_reset_password`. The client keeps the session token in localStorage (`naskah.session`).
- Visibility: `public` (every member of the space), `partial` (owner + accepted shares),
  `private` (owner), all within the set's space. `naskah_visible()` is the member rule; `list_sets` also returns every public set to anyone.
  With a valid admin key (`p_admin`, signed in) `list_sets`/`list_folders` return every set and folder in every space, private and trashed ones too;
  the cards then show 비공개/일부 공개 on other people's items.
- Admin = whoever knows the admin key (stored as a hash in `settings`); it is passed as `p_admin`.
  Admin mode can do everything an owner can: `update_set`/`set_kind`/`share_set`/`purge_set` and the folder RPCs `save_folder`
  (editing), `delete_folder`, `get_folder_shares`, `set_folder_kind` all take `p_admin`. On the page `canModify`/`canVisOf`/`canFolder`
  are true for the admin (gears on every card, drag any set into any folder, 세트 설정 folder select lists every folder of the space).
  `share_set`/`get_shares` take `p_admin` too, so an admin can change any unfiled set's visibility (shares still skip the owner
  and non-members of the space).
- Audio files: public Storage bucket `audio`, random UUID names. Uploads are open to the anon key
  (known gap: not tied to login).

## Conventions

- Escape every value from the server, a file or a user with `esc()` before it goes into HTML.
- The app script is wrapped in a block `{ … }`, so `S`, `B` and friends are **not** on `window`; UI tests must check the
  page (DOM), not `page.evaluate("S…")`.
- Clip playback stops via `armStop()` (a timer that re-arms closer to the end), not animation frames, which browsers
  throttle in the background; keep it that way or clips run into the next line.
- At play time `playEnd(i)` trims a clip to its voice: if the saved end sits on sound right before the next line it
  is pulled back to the quietest point, and trailing silence is cut to 0.12s. A segment whose end was set by hand in
  구간 수정 carries `m:1` and is played exactly. Boundaries are shared while editing: moving a line's end sets the next
  line's start to the same time, and moving a line's start sets the previous line's end (marked `m:1`).
  `playRange` (구간 수정 previews) plays the saved values exactly.
- Per-line sound (recorded sets): `segs[i]` may carry `tts:1` (machine voice) or `clip:{path,mime}` (that line's own
  recording, uploaded to the `audio` bucket like any recording, played with a separate Audio element; kept offline as
  `clip:<path>`). `segCopy` keeps these keys everywhere segs are copied. Lines inserted into a recorded script get
  `tts:1` by default. Chosen in 구간 수정 ("이 멘트 소리").
- A line row shows, in `.tt`: pronunciation (`.pr`, big and bold) → Korean meaning (`.ko`) → the original text (`.tx`, small grey).
  With 발음 표시 off (`body.hpr`) or no pronunciation (`.tt.nopr`) the original text moves back on top at full size.
- Pause (`pausePlay`) keeps `S.paused` (line, rep count, audio position or the pending follow-along step); the play
  button resumes from there (`resume`). Tapping a line, prev/next or opening a set starts fresh.
- Keep user-facing text in plain, friendly Korean (해요체), matching the existing copy.
- Mobile first: 44px touch targets, layout checked at 390px wide.
- Don't put the Supabase `service_role`/secret key anywhere in this repo; only the anon/publishable key.
- Script lines starting with `#` are notes (`##` = bold section title, `#` = grey memo): `parseScript` keeps them out of
  the items (so `segs`/`spk`/`pr` indexes don't move) and returns them as `items.notes` (`{at, t, h}` = shown before
  line `at`; `h` = title). Editing only notes keeps `segs`.
  Titles get a 목차 select (`#toc`) at the start of the sticky toggle row: picking one scrolls to it, scrolling
  shows the current section (`tocUI`/`tocSync`, title rows carry `data-tk` = index in `S.notes`).
- Two top tabs, 대본 and 회화, both showing the library filtered by `kind` ('script' | 'talk', `B.kind`; route `#talk`).
  `sets.kind` / `folders.kind` are changed with `set_kind` (owner or admin) and `set_folder_kind` (owner; also moves the
  sets inside). A set in a folder follows the folder (`kindOf`). `create_set` has no kind, so `addSet` calls `set_kind`
  after it. The 회화 tab shows the 한국어로 물어보기 box above its list; its top-level order/pins use scope
  `talk:<space>`. `setMainTab` marks the tab (the login form has its own `setTab`).
- Offline saves (`/* ---------- offline saves` in index.html): IndexedDB `naskah-off` holds `idx` (`OFF.sets[id]={row,own,via,size}`,
  `OFF.folders`, `OFF.spaces`) and `aud:<id>` recording blobs. Nothing is saved automatically on play. `offSync()` runs after
  every successful `load()` (refreshes rows/audio, adds sets newly put in a saved folder). When `load()` fails and something
  is saved, `enterOffline()` swaps `B.rawSets/rawFolders/spaces` for the saved copies and sets `B.offline` (read-only:
  `canModify` is false, `body.offline` hides network-only buttons). `getAudio` prefers the saved blob.
  The mock goes "offline" when localStorage `sbmock.down` is set.
- List order is per person (no sort menu): `list_orders` (`get_orders`/`save_order`) holds, per account and list
  (`top:<space id>` or `folder:<folder id>`), the keys `f:<id>`/`s:<id>` in order. The page mirrors it in localStorage
  (`naskah.orders.u.<account>`; signed-out people only have `naskah.orders`). `ordered()` puts items missing from the
  saved order (new ones) on top; with no saved order it is folders first, then latest edited. Cards are dragged
  directly (no handle): touch needs a ~0.4s still hold (moving earlier scrolls as usual), a mouse drags after 6px,
  Alt+↑/↓ on a focused card moves one step; the click right after a drag is swallowed (`eatClick`). A drag stays within its group (pinned / own) and the shown order is merged into the full order
  (`mergeOrder`, the list may be filtered by language). `renderLib` skips while a drag is on.
  Dragging one of my own set cards also moves it between folders (`mvTargets`, `dropAt`): held over the middle of one of my
  folder cards, that folder lights up (`li.drop`, drawn above the faded card) and the list stops reordering; dropping there puts
  the set in. Inside a folder, `body.dragout` makes `#libTop` sticky and turns `#fBack` into a "↩ 여기에 놓으면 폴더 밖으로 꺼내요"
  drop box. `moveToFolder` = `update_set` folder_id, then `set_kind` so the set keeps or takes the folder's tab. The 세트 설정
  폴더 select still does the same.
- Admin pins: `list_pins` (anyone reads) / `save_pins` (admin key, signed in) keep per list the keys shown on top for
  everyone, in the admin's order. `arrange()` = pinned first, then `ordered()`. The two groups
  (`data-g="p"`/`"o"`) move separately; only an admin sees the pin button (next to the gear) and can move pinned rows.
- 한국어로 물어보기: `translate_ko(p_token, p_text, p_target)` (not `translate`, which is a built-in Postgres function) calls
  DeepL from Postgres through Supabase's `http` extension with `settings.deepl_key` (free keys ending `:fx` go to
  api-free.deepl.com). 300 chars per call; signed in: 200 calls / 3000 chars a day per account; signed out: 50 calls /
  1000 chars a day per hashed client IP (`naskah_client_key()` from the request headers) and 8000 chars a day for all
  guests together (`translate_uses`). A mic button fills the box with browser speech recognition (ko-KR) and translates.
  The 회화 box always translates to Indonesian (no language picker; the RPC still accepts other DeepL targets) and
  adds Hangul pronunciation (`pronounce`); it reads aloud only when ▶ is pressed (speechSynthesis);
  the last 10 answers stay in `naskah.askHist`. The DB test stubs the `http` extension with a fake DeepL.
- Editing a script never re-splits the whole recording: `reuseSegs` matches old/new lines by text (LCS); matched lines
  keep their segment (hand fixes too), same-size stretches of similar lines (`similar`, letter-pair overlap ≥ 0.5) keep
  theirs one to one, and only other stretches are re-split inside their own time span (`splitRange` runs `segment` on
  that slice of the analysis). Notes-only edits keep `segs` untouched. A new recording still re-splits everything.
- Deleting lives in the settings forms: 세트 설정 has 이 대본 삭제 (moves to trash, asks once) and 폴더 설정 has 이 폴더 삭제
  (`delete_folder`, owner only). The practice view has no delete button.
- AI voice (ElevenLabs): `tts_ai(p_token, p_text, p_voice, p_lang)` (signed in; 300 chars per call, 300 calls / 5000 chars a day per account, 10000 chars a day for everyone together (`too_many_all`);
  `tts_uses`) calls `/v1/text-to-speech/<voice>/with-timestamps` through the `http` extension and returns
  `audio_base64` (JSON, so no binary through pgsql-http). `p_voice` is an index into `settings.eleven_voices` (set to Velora
  `TrU3igk19A4aIUi2GAA2` / Hanif `z74Ral4W13U7aC4c0rKy` by a migration; empty = BonaErwin `GmkWJneRwj7Dm7KM5NPf`; library voices; when the plan refuses it, retries with premade Sarah/Roger by index and
  returns `fallback: true`, which the page mentions); model `settings.eleven_model` (default `eleven_flash_v2_5`, gets `language_code`).
  Six voices (`settings.eleven_voices` + `eleven_voice_names` + `eleven_voice_previews`, even = female, odd = male);
  `ai_voices()` gives numbers, names and preview mp3s to the page. Per script `sets.voices` = `{speaker: number}` ("" = lines
  without a speaker; saved via `update_set`), chosen in 🎙 AI 목소리 (`vcRender`, ▶ preview, redo the changed speakers' AI
  lines); `aiFill(set, only, vOver)` uses the override, else `set.voices`, else the speaker's order. The add/edit panel has a
  per-line 목소리 select (`#alVc`).
  The page (`aiFill`) uploads each mp3 to the `audio` bucket and stores it as that line's `clip` with `ai:1`; voice = the
  line's first speaker's order. Fills lines with no own sound (`tts` sets, or `tts:1` lines); 구간 수정 has an AI 음성 choice
  per line (in `tts` sets the same toggle is called 멘트 소리: no start/end, no 전체 녹음 choice); ✨ AI 음성으로 저장 (new set) and ✨ AI 음성 만들기 (practice). Own clips play before machine voice, also in
  `tts` sets. Editing a `tts` set keeps clips by line text; if the set used AI voice, new lines are filled automatically.
  The DB test fakes ElevenLabs in the `http` stub; the mock has `tts_ai` (`sbmock.noai` = not configured).
- ✎ 대본 편집 (practice view, `canModify`) toggles `S.addMode`: `render` adds a `+` (`li.gap`, `data-gap` = insert after
  that index, -1 = first; placed right after each line so it lands before the next notes) and ✎/🗑 on lines (`data-lnop`)
  and notes (`data-ntop`). `S.al` = `{type:'add',at}` | `{type:'ln',i}` | `{type:'nt',n}`; `render` moves the `#addLn` panel
  into that `li.alslot` (it lives in `#addLnHome` otherwise). Kinds: line / `## ` title / `# ` memo. Lines are written as
  `speaker: text | 발음 | 뜻` (`| 뜻 | 발음` for old `kp` sets) so they are one item in any split mode; `explode` first splits
  a raw line holding several sentences into one row per item. `commitScript` saves script + segs/spk/pr spliced to match
  (other lines keep their sound) and pins `mode` for `auto` sets. Sound: AI (`aiFill`), machine voice, an uploaded file
  (`attachClip`) or, when editing, keep (an AI line whose text changed is redone). Notes map to raw lines by order (`rawNote`).
  Don't call a class `del` (that's the page-bottom button row style).
  Reordering goes through `commitOrder(seq)`: `seq` = the shown order as `{i}` (line) / `{n}` (note) entries (`curSeq()`); it
  explodes every line to its own raw line, rewrites the script in that order and permutes `segs`/`spk`/`pr` with the lines, so
  each line keeps its piece of the recording or clip. Users: ↑/↓ on a line (`moveLine`, swaps with the next line; notes stay),
  ↑/↓ on a `##` title (`moveSection`, swaps whole sections: `seqBlocks` = [before the first title], then title + rows up to the
  next title), and dragging the ⠿ handle (`data-grip`, `lnDragStart`…`lnDragEnd`; immediate, `touch-action:none`): a line moves
  among lines and notes (`body.lndrag` hides the + rows), a title folds the list to its titles (`body.secdrag`) and moves its
  section. After add/edit the saved row is centred (`focusRow`, after the save message has pushed the page).
  Because lines can be out of time order, `playEnd` and the 구간 수정 shared boundaries use `tNb(i,±1)` (the neighbouring segment in
  the recording's time, skipping `tts`/`clip` lines), never `segs[i±1]`.
- Toggles in the practice view (`tog(...)` buttons such as 구간 수정 / 화자 지정 / 발음 표시, and ✎ 대본 편집) run through `keepView`: the
  playing line if on screen, else the line nearest the middle, stays at the same height on screen after the re-layout. Nothing
  moves while the list hasn't been scrolled under the sticky toggle row yet.
- Swipe back (`/* ---------- swipe back`): a right swipe (touch, ≥90px, mostly horizontal) presses the current screen's own back
  button (`swTarget`: practice → closes the add/edit panel or 🎙 panel first, else `#backBtn`; forms/trash/me/spaces/auth → their
  cancel/close; a folder → `#fBack`; the top list → nothing). Ignored when it starts in inputs, the canvas, the add panel or a
  horizontally scrollable box, and while a card drag is on. `#setup`/`#fldForm` with typed changes (`swDirty`) ask first.
  `#swBack` is the arrow that follows the finger.
- 대본 내려받기 (`#dlBtn`, practice view bottom, anyone who can see the set): `scriptText()` writes the script as shown
  (notes, first speaker, `prOf` pronunciation, 뜻) as `speaker: text | 발음 | 뜻` lines into a UTF-8 .txt via `saveFile`.
- Backup lives in 내 정보 (`#me`, no separate page): export takes every set the person can see in all spaces
  (`B.rawSets`, trash included, with `kind`); import skips scripts already in any space and adds the rest to the current space.
- Backups use `app: 'latihan-naskah'` in the JSON — keep that id so older backups still import.
