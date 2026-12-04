// Database test for supabase/migrations + admin-settings.sql, run against an in-process Postgres (PGlite).
//   npm install && npm run test:db
// Stubs the Supabase pieces the SQL touches (roles, storage schema, extensions schema),
// runs every migration in order twice (each must stay idempotent), checks that admin mode stays
// locked until admin-settings.sql runs, then exercises the RPCs as the anon role.
// A second database checks the one-time move of existing data into the first space.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];
const check = (cond, label) => { console.log((cond ? '  ok   ' : '  FAIL ') + label); if (!cond) failures.push(label); };
const STUB = `create schema extensions; create role anon nologin; create role authenticated nologin;
create schema storage;
create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id serial, bucket_id text, name text); alter table storage.objects enable row level security;
grant usage on schema public to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;`;
const migDir = path.join(root, 'supabase', 'migrations');
const migrations = fs.readdirSync(migDir).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort();
const sqlOf = (f) => fs.readFileSync(path.join(migDir, f), 'utf8');
const helpers = (db) => {
  const q = async (s, p) => { try { return (await db.query(s, p)).rows; } catch (e) { return 'ERR ' + e.message; } };
  const one = async (s, p) => { const r = await q(s, p); return typeof r === 'string' ? r : Object.values(r[0] || {})[0]; };
  return { q, one };
};

const db = new PGlite({ extensions: { pgcrypto } });
const { q, one } = helpers(db);
await db.exec(STUB);
check(migrations.length === fs.readdirSync(migDir).length, 'every migration file is named <14-digit timestamp>_name.sql');
for (let i = 0; i < 2; i++) for (const f of migrations) await db.exec(sqlOf(f));
console.log(`${migrations.length} migration(s) ran twice`);
// stand-in for Supabase's http extension: a fake DeepL that answers by the key it is sent
await db.exec(`create domain extensions.http_method as text;
create type extensions.http_header as (field varchar, value varchar);
create type extensions.http_request as (method extensions.http_method, uri varchar, headers extensions.http_header[], content_type varchar, content varchar);
create type extensions.http_response as (status integer, content_type varchar, headers extensions.http_header[], content varchar);
create function extensions.http_header(f varchar, v varchar) returns extensions.http_header language sql as $$ select row(f, v)::extensions.http_header $$;
create function extensions.http_set_curlopt(o varchar, v varchar) returns boolean language sql as $$ select true $$;
create table extensions.http_log(uri text, auth text, body text);
create function extensions.http(r extensions.http_request) returns extensions.http_response language plpgsql as $$
declare auth text := (r.headers[1]).value;
begin
  insert into extensions.http_log values (r.uri, auth, r.content);
  if r.uri like 'https://api.elevenlabs.io/%' then
    if auth like '%bad%' then return row(401, 'application/json', null, '{"detail":{"status":"invalid_api_key"}}')::extensions.http_response; end if;
    if auth like '%quota%' then return row(401, 'application/json', null, '{"detail":{"status":"quota_exceeded"}}')::extensions.http_response; end if;
    if auth like '%boom%' then raise exception 'Timeout was reached (key %)', auth; end if;
    if auth like '%free%' and r.uri not like '%EXAVITQu4vr4xnSDxMaL%' and r.uri not like '%CwhRBWXzGAHq8TQ4Fs17%' then return row(402, 'application/json', null, '{"detail":{"status":"paid_plan_required"}}')::extensions.http_response; end if;
    return row(200, 'application/json', null, jsonb_build_object('audio_base64', encode(convert_to(r.content::jsonb->>'text', 'UTF8'), 'base64'), 'alignment', null)::text)::extensions.http_response;
  end if;
  if auth like '%bad%' then return row(403, 'application/json', null, '{}')::extensions.http_response; end if;
  if auth like '%quota%' then return row(456, 'application/json', null, '{}')::extensions.http_response; end if;
  return row(200, 'application/json', null, jsonb_build_object('translations', jsonb_build_array(jsonb_build_object('text',
    '[' || (r.content::jsonb->>'target_lang') || '] ' || (r.content::jsonb->'text'->>0))))::text)::extensions.http_response;
end $$;`);

const ADMIN = '여기에-관리자-키를-적으세요';
console.log('admin locked until admin-settings.sql');
await db.exec('set role anon');
check((await one('select needs_join_code()')) === false, 'sign-up needs no join code');
check((await one('select is_admin($1)', [ADMIN])) === false, 'admin key unknown before admin settings');
await db.exec('reset role');
await db.exec(fs.readFileSync(path.join(root, 'admin-settings.sql'), 'utf8'));
for (const f of migrations) await db.exec(sqlOf(f));
await db.exec('set role anon');
check((await one('select is_admin($1)', [ADMIN])) === true, 'admin settings survive re-running migrations');
check((await one('select needs_join_code()')) === false, 'admin settings keep sign-up open');
const titles = async (t) => (await one('select list_sets($1)', [t ?? null])).map((s) => s.title).sort().join(',');

console.log('accounts');
const ja = await one(`select sign_up('Joanna','조안나','secret1',null)`);
check(ja.token && ja.login === 'joanna', 'sign up without a code lowercases id and returns session');
check((await one(`select sign_up('joanna','x','secret1',null)`)).error === 'id_taken', 'duplicate id rejected');
const bu = await one(`select sign_up('budi','Budi','password',null)`);
const cy = await one(`select sign_up('cyril','Cyril','password',null)`);
check((await one(`select sign_in('joanna','nope')`)).error === 'bad_login', 'wrong password rejected');
check(typeof (await q('select * from accounts')) === 'string', 'accounts table not readable directly');

console.log('spaces');
check((await one('select save_space($1,$2,null,$3)', [bu.token, 'wrong', 'x'])).error === 'forbidden', 'only admin can create a space');
const S1 = (await one('select save_space($1,$2,null,$3)', [ja.token, ADMIN, '인도네시아어반'])).id;
check(!!S1, 'admin creates a space');
check((await one('select save_space($1,$2,null,$3)', [ja.token, ADMIN, '  '])).error === 'bad_name', 'a space needs a name');
const S2 = (await one('select save_space($1,$2,null,$3)', [ja.token, ADMIN, '다른 반'])).id;
check((await one('select join_space($1,$2)', [bu.token, '00000000-0000-4000-8000-000000000000'])).error === 'not_found', 'joining a missing space fails');
const jb = await one('select join_space($1,$2)', [bu.token, S1]);
check(jb.ok && jb.id === S1 && jb.name === '인도네시아어반', 'anyone signed in joins a space by picking it, no code');
check((await one('select join_space($1,$2)', [bu.token, S1])).ok, 'joining twice is fine');
check((await one('select join_space($1,$2)', [null, S1])).error === 'auth', 'guest cannot join');
const bs = await one('select list_spaces($1)', [bu.token]);
check(bs.length === 2 && bs.find((s) => s.id === S1).member && !bs.find((s) => s.id === S2).member && bs.find((s) => s.id === S1).members === 2, 'everyone sees every space, with whether they are a member');
check(bs.every((s) => !('join_code' in s)), 'no join codes are sent');
check((await one('select list_spaces($1)', [null])).length === 2, 'guests see every space too');
await one('select save_space($1,$2,$3,$4)', [ja.token, ADMIN, S2, '다른 반 B']);
check((await one('select list_spaces($1)', [ja.token])).some((s) => s.name === '다른 반 B'), 'admin renames a space');
check(typeof (await q("select check_code('x')")) === 'string' && typeof (await q("select join_space('x','kode')")) === 'string', 'the old join-code functions are gone');
check(typeof (await q('select * from spaces')) === 'string', 'spaces table not readable directly');

console.log('visibility inside a space');
const mk = (t, v, extra = {}, tok = ja.token, sp = S1) => one('select create_set($1::jsonb,$2)', [JSON.stringify({ title: t, script: 'x', visibility: v, space_id: sp, ...extra }), tok]);
check(String(await q('select create_set($1::jsonb,$2)', [JSON.stringify({ title: 'no space', script: 'x' }), ja.token])).includes('no_space'), 'a set needs a space');
check(String(await mk('not member', 'public', {}, bu.token, S2)).includes('no_space'), 'cannot add a set to a space you are not in');
await mk('pub', 'public', { lang: 'en' });
await mk('priv', 'private');
const part = await mk('part', 'partial', { share: [bu.id, cy.id] });
check(await titles(null) === 'pub', 'guests see public sets only');
check(await titles(cy.token) === 'pub', 'non-members see public sets only');
check(await titles(ja.token) === 'part,priv,pub', 'owner sees all own sets');
check(await titles(bu.token) === 'pub', 'member sees public sets of the space');
const inv = await one('select list_inbox($1)', [bu.token]);
check(inv.length === 1 && inv[0].space_name === '인도네시아어반', 'member has an invite with the space name');
check((await one('select list_inbox($1)', [cy.token])).length === 0, 'sharing with a non-member is ignored');
await one('select respond_share($1,$2,true)', [bu.token, part]);
check(await titles(bu.token) === 'part,pub', 'accepted set visible to recipient');
check(String(await q(`select update_set($1,$2,'{"pr":[]}'::jsonb)`, [part, bu.token])).startsWith('ERR'), 'recipient cannot edit');
check(!String(await q(`select update_set($1,$2,'{"pr":[]}'::jsonb,$3)`, [part, bu.token, ADMIN])).startsWith('ERR'), 'admin key can edit');
check(String(await q(`select create_set('{"script":"x"}'::jsonb,null)`)).startsWith('ERR'), 'guest cannot create');
const found = async (t, query, sp) => (await one('select find_users($1,$2,$3)', [t, query, sp])).map((u) => u.login).join();
check(await found(ja.token, 'bu', S1) === 'budi' && await found(ja.token, 'cy', S1) === '', 'finding people to share with: members of the space only');
check(await found(ja.token, 'bu', null) === '' && await found(cy.token, 'jo', S1) === '', 'no search without being a member of that space');
check((await one('select list_sets($1)', [ja.token])).every((r) => r.space_id === S1), 'sets carry their space_id');

console.log('set settings');
const ed = await mk('edit me', 'private', { tts: true });
await one('select update_set($1,$2,$3::jsonb)', [ed, ja.token, JSON.stringify({ script: 'a\nb', mode: 'line', tts: false, audio_path: 'x.m4a', audio_mime: 'audio/mp4', dur: 3.5, name: 'rec.m4a', segs: [{ s: 0, e: 1 }, { s: 1, e: 2 }] })]);
let row = (await one('select list_sets($1)', [ja.token])).find((r) => r.id === ed);
check(row.script === 'a\nb' && row.mode === 'line' && row.tts === false && row.audio_path === 'x.m4a' && row.dur === 3.5 && row.segs.length === 2, 'owner can add a recording and change the script');
await one('select update_set($1,$2,$3::jsonb)', [ed, ja.token, JSON.stringify({ tts: true, audio_path: null, audio_mime: null, dur: null, segs: [] })]);
row = (await one('select list_sets($1)', [ja.token])).find((r) => r.id === ed);
check(row.tts === true && row.audio_path === null && row.dur === null && row.script === 'a\nb', 'owner can switch back to machine voice; untouched fields stay');
check(String(await q(`select update_set($1,$2,'{"script":""}'::jsonb)`, [ed, ja.token])).startsWith('ERR'), 'empty script rejected');
check(String(await q(`select update_set($1,$2,'{"title":"x"}'::jsonb)`, [ed, bu.token])).startsWith('ERR'), 'other user cannot change settings');
check(!JSON.stringify(await one('select list_sets($1)', [ja.token])).includes('owner_hash'), 'owner_hash never returned');
const vis = async (id) => (await one('select list_sets($1)', [ja.token])).find((r) => r.id === id).visibility;
check((await one('select share_set($1,$2,$3)', [bu.token, ed, 'public'])).error === 'forbidden' && await vis(ed) === 'private', 'other user cannot change visibility');
check((await one('select share_set($1,$2,$3,null,$4)', [bu.token, ed, 'public', 'wrong'])).error === 'forbidden', 'wrong admin key cannot change visibility');
check((await one('select share_set($1,$2,$3,null,$4)', [null, ed, 'public', ADMIN])).error === 'auth', 'admin key alone (signed out) cannot change visibility');
check((await one('select share_set($1,$2,$3,null,$4)', [bu.token, ed, 'public', ADMIN])).ok && await vis(ed) === 'public', 'admin changes visibility of someone else\'s set');
await one('select share_set($1,$2,$3,$4,$5)', [bu.token, ed, 'partial', [ja.id, bu.id, cy.id], ADMIN]);
const esh = await one('select get_shares($1,$2,$3)', [bu.token, ed, ADMIN]);
check(esh.map((u) => u.login).join() === 'budi', 'admin partial share skips the owner and non-members');
check((await one('select get_shares($1,$2)', [bu.token, ed])).length === 0, 'shares list hidden from others without the admin key');
check((await one('select share_set($1,$2,$3)', [ja.token, ed, 'private'])).ok && await vis(ed) === 'private', 'owner still changes visibility');

console.log('folders');
const ids = async (t) => (await one('select list_sets($1)', [t ?? null])).map((r) => r.title);
const fnames = async (t) => (await one('select list_folders($1)', [t ?? null])).map((f) => f.title).sort().join(',');
const newFolder = (tok, title, vis, sp = S1) => one('select save_folder($1,null,$2,$3,null,$4)', [tok, title, vis, sp]);
const fo = (await newFolder(ja.token, '여행 회화', 'private')).id;
check(!!fo, 'owner can create a folder');
check((await newFolder(null, 'x', 'public')).error === 'auth', 'guest cannot create a folder');
check((await newFolder(ja.token, '  ', 'public')).error === 'bad_title', 'empty folder name rejected');
check((await newFolder(cy.token, 'x', 'public')).error === 'no_space', 'cannot create a folder in a space you are not in');
const inF = await mk('in folder', 'public');
await one('select update_set($1,$2,$3::jsonb)', [inF, ja.token, JSON.stringify({ folder_id: fo })]);
check(!(await ids(bu.token)).includes('in folder'), 'public set inside a private folder is hidden from other members');
check((await ids(ja.token)).includes('in folder'), 'owner still sees it');
check(await fnames(bu.token) === '' && await fnames(ja.token) === '여행 회화', 'private folder listed only for owner');
const admSets = async (t, k) => (await one('select list_sets($1,null,$2)', [t, k])).map((r) => r.title);
check((await admSets(cy.token, ADMIN)).includes('priv') && (await admSets(cy.token, ADMIN)).includes('in folder'), 'admin key sees every set, even private ones in other spaces');
check(!(await admSets(cy.token, 'wrong')).includes('priv') && !(await admSets(null, ADMIN)).includes('priv'), 'wrong key or signed out: no extra sets');
check((await one('select list_folders($1,null,$2)', [cy.token, ADMIN])).some((f) => f.title === '여행 회화'), 'admin key sees every folder');
check((await one('select list_folders($1,null,$2)', [cy.token, 'wrong'])).every((f) => f.title !== '여행 회화'), 'wrong key sees no private folder');
const buSet = await mk('budi set', 'public', {}, bu.token);
check(String(await q('select update_set($1,$2,$3::jsonb)', [buSet, bu.token, JSON.stringify({ folder_id: fo })])).includes('bad_folder'), "cannot put a set into someone else's folder");
const foOther = (await newFolder(ja.token, 'other space folder', 'public', S2)).id;
check(String(await q('select update_set($1,$2,$3::jsonb)', [inF, ja.token, JSON.stringify({ folder_id: foOther })])).includes('bad_folder'), 'cannot put a set into a folder of another space');
check((await one('select save_folder($1,$2,$3,$4)', [bu.token, fo, 'hack', 'public'])).error === 'forbidden', "cannot edit someone else's folder");

await one('select save_folder($1,$2,$3,$4)', [ja.token, fo, '여행 회화', 'public']);
check((await ids(bu.token)).includes('in folder') && (await fnames(bu.token)).split(',').includes('여행 회화'), 'public folder shows its sets to members');
check((await fnames(cy.token)).split(',').includes('여행 회화') && (await ids(cy.token)).includes('in folder'), 'and to everyone else (spaces are open)');
const privInPub = await mk('private set in public folder', 'private');
await one('select update_set($1,$2,$3::jsonb)', [privInPub, ja.token, JSON.stringify({ folder_id: fo })]);
check((await ids(bu.token)).includes('private set in public folder'), "a set in a folder follows the folder's visibility");

await one('select save_folder($1,$2,$3,$4,$5::uuid[])', [ja.token, fo, '여행 회화', 'partial', [bu.id, cy.id]]);
check(!(await ids(bu.token)).includes('in folder'), 'partial folder hidden before accepting');
const inbox = await one('select list_inbox($1)', [bu.token]);
check(inbox.some((x) => x.kind === 'folder' && x.folder_id === fo && x.count === 2 && x.space_id === S1), 'recipient gets a folder invite with the set count');
const fs1 = await one('select get_folder_shares($1,$2)', [ja.token, fo]);
check(fs1.length === 1 && fs1[0].status === 'pending', 'owner sees pending folder share; non-member was not added');
await one('select respond_folder_share($1,$2,true)', [bu.token, fo]);
const later = await mk('added later', 'private');
await one('select update_set($1,$2,$3::jsonb)', [later, ja.token, JSON.stringify({ folder_id: fo })]);
const bv = await one('select list_sets($1)', [bu.token]);
check(['in folder', 'added later'].every((t) => bv.some((r) => r.title === t && r.shared_with_me)), 'accepted folder shows all its sets, including ones added later');
check((await one('select list_folders($1)', [bu.token])).some((f) => f.id === fo && f.shared_with_me && f.space_id === S1), 'accepted folder listed as shared with me');
check(String(await q('select update_set($1,$2,$3::jsonb)', [later, bu.token, '{"title":"x"}'])).startsWith('ERR'), 'recipient cannot edit sets in a shared folder');

await one('select update_set($1,$2,$3::jsonb)', [later, ja.token, JSON.stringify({ folder_id: null })]);
check(!(await ids(bu.token)).includes('added later'), "moving a set out of the folder brings back the set's own visibility");

check((await one('select delete_folder($1,$2)', [bu.token, fo])).error === 'forbidden', "cannot delete someone else's folder");

// admin key: anything goes
{
  const kindF = async (tok, id) => (await one('select list_folders($1,null,$2)', [tok, ADMIN])).find((f) => f.id === id);
  check((await one('select save_folder($1,$2,$3,$4,null,null,$5)', [bu.token, fo, '관리자가 고침', 'public', ADMIN])).ok
    && (await kindF(bu.token, fo)).title === '관리자가 고침', "admin can edit someone else's folder");
  await one('select save_folder($1,$2,$3,$4)', [ja.token, fo, '여행 회화', 'public']);
  check(Array.isArray(await one('select get_folder_shares($1,$2,$3)', [bu.token, fo, ADMIN])), "admin can read someone else's folder shares");
  check(!String(await q('select update_set($1,$2,$3::jsonb,$4)', [buSet, bu.token, JSON.stringify({ folder_id: fo }), ADMIN])).includes('bad_folder')
    && (await one('select list_sets($1,null,$2)', [bu.token, ADMIN])).find((r) => r.id === buSet).folder_id === fo, "admin can put a set into someone else's folder");
  await one('select update_set($1,$2,$3::jsonb)', [buSet, bu.token, JSON.stringify({ folder_id: null })]);
  check((await one('select set_folder_kind($1,$2,$3,$4)', [bu.token, fo, 'talk', ADMIN])).ok, "admin can change someone else's folder tab");
  await one('select set_folder_kind($1,$2,$3)', [ja.token, fo, 'script']);
  const tmp = (await newFolder(ja.token, '지울 폴더', 'public')).id;
  check((await one('select delete_folder($1,$2,$3)', [bu.token, tmp, ADMIN])).ok && !(await fnames(ja.token)).includes('지울 폴더'), "admin can delete someone else's folder");
  check((await one('select delete_folder($1,$2,$3)', [bu.token, fo, 'wrong-key'])).error === 'forbidden', 'a wrong admin key does not help');
}
await one('select delete_folder($1,$2)', [ja.token, fo]);
check(!(await fnames(ja.token)).includes('여행 회화'), 'folder deleted');
check((await ids(bu.token)).includes('in folder') && (await ids(ja.token)).includes('private set in public folder'), 'deleting a folder keeps its sets and who can see them');
check((await one('select list_sets($1)', [ja.token])).every((r) => r.folder_id === null), 'sets moved out of the deleted folder');

console.log('list order (per person)');
const fk = 'f:' + '11111111-1111-4111-8111-111111111111', sk1 = 's:' + '22222222-2222-4222-8222-222222222222';
check((await one('select get_orders($1)', [null])).error === 'auth' && (await one('select save_order($1,$2,$3)', [null, 'top:' + S1, [fk]])).error === 'auth', 'guests keep their order on the device only');
check((await one('select save_order($1,$2,$3)', [ja.token, 'top:' + S1, [sk1, fk]])).ok, 'saving an order');
check(JSON.stringify((await one('select get_orders($1)', [ja.token]))['top:' + S1]) === JSON.stringify([sk1, fk]), 'reading it back in order');
check(JSON.stringify(await one('select get_orders($1)', [bu.token])) === '{}', "nobody sees someone else's order");
await one('select save_order($1,$2,$3)', [ja.token, 'top:' + S1, [fk, sk1]]);
check(JSON.stringify((await one('select get_orders($1)', [ja.token]))['top:' + S1]) === JSON.stringify([fk, sk1]), 'saving again replaces it');
check((await one('select save_order($1,$2,$3)', [ja.token, 'nope', [fk]])).error === 'bad_scope' && (await one('select save_order($1,$2,$3)', [ja.token, 'top:' + S1, ['x:1']])).error === 'bad_items', 'bad lists and items are rejected');
await one('select save_order($1,$2,$3)', [ja.token, 'top:' + S1, []]);
check(!('top:' + S1 in (await one('select get_orders($1)', [ja.token]))), 'an empty order is removed');
check(typeof (await q('select * from list_orders')) === 'string', 'orders table not readable directly');

console.log('admin pins (top of everyone\'s list)');
check(JSON.stringify(await one('select list_pins()')) === '{}', 'no pins at first');
check((await one('select save_pins($1,$2,$3,$4)', [bu.token, 'wrong', 'top:' + S1, [sk1]])).error === 'forbidden', 'only the admin key can pin');
check((await one('select save_pins($1,$2,$3,$4)', [null, ADMIN, 'top:' + S1, [sk1]])).error === 'auth', 'the admin must be signed in to pin');
check((await one('select save_pins($1,$2,$3,$4)', [bu.token, ADMIN, 'top:' + S1, [sk1, fk]])).ok, 'admin pins items');
check(JSON.stringify((await one('select list_pins()'))['top:' + S1]) === JSON.stringify([sk1, fk]), 'everyone (even guests) reads pins in order');
check((await one('select save_pins($1,$2,$3,$4)', [bu.token, ADMIN, 'top:' + S1, ['bad']])).error === 'bad_items', 'bad pin items rejected');
await one('select save_pins($1,$2,$3,$4)', [bu.token, ADMIN, 'top:' + S1, []]);
check(JSON.stringify(await one('select list_pins()')) === '{}', 'unpinning everything removes the list');
check(typeof (await q('select * from list_pins')) === 'string', 'pins table not readable directly');

console.log('translate (DeepL)');
const tr = (tok, text, lang) => one('select translate_ko($1,$2,$3)', [tok, text, lang ?? 'ID']);
check((await tr('not-a-session', '안녕하세요')).error === 'auth' && (await tr(null, '안녕하세요')).error === 'not_configured', 'a stale session is refused; guests are allowed');
check((await tr(ja.token, '안녕하세요')).error === 'not_configured', 'off until the owner adds a DeepL key');
await db.exec("reset role; update settings set deepl_key = 'test-key:fx' where id = 1; set role anon");
const t1 = await tr(ja.token, ' 안녕하세요 ');
check(t1.ok && t1.text === '[ID] 안녕하세요', 'translates Korean to Indonesian');
const asIp = (ip) => db.exec(`set request.headers = '${JSON.stringify({ 'cf-connecting-ip': ip })}'`);
await asIp('10.0.0.1');
check((await tr(null, '안녕하세요')).ok, 'guests (not signed in) can translate');
for (let i = 0; i < 3; i++) await tr(null, '가'.repeat(300));
check((await tr(null, '나'.repeat(300))).error === 'too_many', 'each guest address has its own daily limit (1000 characters)');
await asIp('10.0.0.2');
check((await tr(null, '나')).ok, 'another address is not affected');
await db.exec('reset role');
check((await db.query("select count(*)::int n from translate_uses where guest like '%10.0.0%'")).rows[0].n === 0, 'guest addresses are stored only as a hash');
await db.exec('set role anon');
let busy = false;
for (let ip = 3; ip < 20 && !busy; ip++) { await asIp('10.0.0.' + ip); for (let i = 0; i < 3; i++) if ((await tr(null, '다'.repeat(300))).error === 'busy') busy = true; }
check(busy && (await tr(ja.token, '라')).ok, 'all guests together stop at 8000 characters a day; members still can');
await db.exec('reset request.headers');
await db.exec('reset role');
const call = (await db.query('select uri, auth, body from extensions.http_log order by ctid desc limit 1')).rows[0];
await db.exec('set role anon');
check(call.uri === 'https://api-free.deepl.com/v2/translate' && call.auth === 'DeepL-Auth-Key test-key:fx' && JSON.parse(call.body).source_lang === 'KO', 'free keys go to api-free.deepl.com with the key header');
check((await tr(ja.token, 'x', 'JA')).text === '[JA] x' && (await tr(ja.token, 'x', 'XX')).error === 'bad_lang', 'other DeepL languages work; unknown ones are refused');
check((await tr(ja.token, '')).error === 'bad_text' && (await tr(ja.token, 'a'.repeat(301))).error === 'bad_text', 'empty or over 300 characters refused');
check(!JSON.stringify(await one('select translate_ko($1,$2)', [ja.token, '키?'])).includes('test-key'), 'the key never comes back');
check(typeof (await q('select deepl_key from settings')) === 'string' && typeof (await q('select * from translate_uses')) === 'string', 'key and usage log not readable directly');
for (let i = 0; i < 10; i++) await tr(bu.token, '가'.repeat(300));
check((await tr(bu.token, '나')).error === 'too_many' && (await tr(ja.token, '나')).ok, 'daily limit per person (3000 characters)');
await db.exec("reset role; update settings set deepl_key = 'bad-key' where id = 1; set role anon");
check((await tr(ja.token, '안녕')).error === 'bad_key', 'a wrong key is reported');
await db.exec("reset role; update settings set deepl_key = 'quota-key:fx' where id = 1; set role anon");
check((await tr(ja.token, '안녕')).error === 'deepl_quota', 'DeepL monthly limit is reported');
await db.exec("reset role; update settings set deepl_key = null where id = 1; set role anon");

console.log('AI voice (ElevenLabs)');
const ai = (tok, text, voice, lang) => one('select tts_ai($1,$2,$3,$4)', [tok, text, voice ?? 0, lang ?? 'id']);
check((await ai(null, 'Halo')).error === 'auth' && (await ai('stale', 'Halo')).error === 'auth', 'signed-in people only');
check((await ai(ja.token, 'Halo')).error === 'not_configured', 'off until the owner adds an ElevenLabs key');
await db.exec("reset role; update settings set eleven_key = 'el-test-key' where id = 1; set role anon");
const a1 = await ai(ja.token, ' Selamat pagi ');
check(a1.ok && Buffer.from(a1.audio, 'base64').toString() === 'Selamat pagi' && a1.mime === 'audio/mpeg', 'returns the line read aloud as base64 mp3');
await db.exec('reset role');
let ec = (await db.query("select uri, auth, body from extensions.http_log where uri like '%elevenlabs%' order by ctid desc limit 1")).rows[0];
await db.exec('set role anon');
check(a1.fallback === false && ec.uri.includes('/text-to-speech/TrU3igk19A4aIUi2GAA2/with-timestamps') && ec.auth === 'el-test-key' && JSON.parse(ec.body).model_id === 'eleven_flash_v2_5' && JSON.parse(ec.body).language_code === 'id', 'default voice, model and language; key goes in the header');
await db.exec("reset role; update settings set eleven_voices = array['EXAVITQu4vr4xnSDxMaL', 'CwhRBWXzGAHq8TQ4Fs17'] where id = 1; set role anon");
await ai(ja.token, 'x', 3, 'ms');
await db.exec("reset role; update settings set eleven_voices = array['TrU3igk19A4aIUi2GAA2', 'z74Ral4W13U7aC4c0rKy', 'yAPFcApIW5eOPVEBGMru', 'QyA8e1kNBFg3cIlYmwLn', 'fUesUKVrbYRcEnWoLXet', 'Aw7qttNp8aSAczVs9nwb'] where id = 1; set role anon");
await db.exec('reset role');
ec = (await db.query("select uri, body from extensions.http_log where uri like '%elevenlabs%' order by ctid desc limit 1")).rows[0];
await db.exec('set role anon');
check(ec.uri.includes('/CwhRBWXzGAHq8TQ4Fs17/') && JSON.parse(ec.body).language_code === 'ms', 'voice numbers wrap around the voice list; language passes through');
check((await ai(ja.token, '')).error === 'bad_text' && (await ai(ja.token, 'a'.repeat(301))).error === 'bad_text', 'empty or over 300 characters refused');
check(!JSON.stringify(await ai(ja.token, 'kunci?')).includes('el-test-key'), 'the key never comes back');
await db.exec("reset role; update settings set eleven_key = 'free-key' where id = 1; set role anon");
const fb = await ai(ja.token, 'Halo', 1);
await db.exec('reset role');
const fbUris = (await db.query("select uri from extensions.http_log where uri like '%elevenlabs%' order by ctid desc limit 2")).rows.map((r) => r.uri);
await db.exec("set role anon; reset role; update settings set eleven_key = 'el-test-key' where id = 1; set role anon");
check(fb.ok && fb.fallback === true && fb.why === 'paid_plan_required' && fbUris[0].includes('/CwhRBWXzGAHq8TQ4Fs17/') && fbUris[1].includes('/z74Ral4W13U7aC4c0rKy/'), 'a voice the plan cannot use falls back to a base voice');
check(typeof (await q('select eleven_key from settings')) === 'string' && typeof (await q('select * from tts_uses')) === 'string', 'key and usage log not readable directly');
for (let i = 0; i < 16; i++) await ai(bu.token, 'b'.repeat(300));
check((await ai(bu.token, 'c'.repeat(300))).error === 'too_many' && (await ai(ja.token, 'c')).ok, 'daily limit per person (5000 characters)');
await db.exec("reset role; insert into tts_uses (account_id, chars) select account_id, 5000 from tts_uses group by account_id order by sum(chars) desc limit 1; set role anon");
const allR = await ai(ja.token, 'c'.repeat(300));
check(allR.error === 'too_many_all', 'daily limit for everyone together (10000 characters)');
await db.exec("reset role; delete from tts_uses where chars = 5000; set role anon");
await db.exec("reset role; update settings set eleven_key = 'boom-key' where id = 1; set role anon");
const boom = await ai(ja.token, 'Halo');
check(boom.error === 'ai_error' && boom.detail.includes('Timeout was reached') && !boom.detail.includes('boom-key'), 'a failed request says why, without the key');
await db.exec("reset role; update settings set eleven_key = 'bad-key' where id = 1; set role anon");
check((await ai(ja.token, 'Halo')).error === 'bad_key', 'a wrong key is reported');
await db.exec("reset role; update settings set eleven_key = 'quota-key' where id = 1; set role anon");
check((await ai(ja.token, 'Halo')).error === 'ai_quota', 'ElevenLabs credits running out is reported');
await db.exec("reset role; update settings set eleven_key = null where id = 1; set role anon");

const av = await one('select ai_voices()');
check(av.length === 6 && av[0].name === 'Velora (여)' && av[1].name === 'Hanif (남)' && av.every((v) => v.preview.startsWith('https://storage.googleapis.com/')), 'six voices to choose from, with names and previews');
check(!JSON.stringify(av).includes('el-test-key') && !JSON.stringify(av).includes('key'), 'no key in the voice list');
await one('select update_set($1,$2,$3::jsonb)', [ed, ja.token, JSON.stringify({ voices: { A: 2, '': 5 } })]);
check(JSON.stringify((await one('select list_sets($1)', [ja.token])).find((r) => r.id === ed).voices) === JSON.stringify({ '': 5, A: 2 }), 'a script keeps its voice per speaker');
await one('select update_set($1,$2,$3::jsonb)', [ed, ja.token, JSON.stringify({ voices: [1, 2] })]);
check((await one('select list_sets($1)', [ja.token])).find((r) => r.id === ed).voices.A === 2, 'voices must be an object');

console.log('대본 / 회화 (kind)');
const kindOf = async (id, tok = ja.token) => (await one('select list_sets($1)', [tok])).find((r) => r.id === id).kind;
check(await kindOf(ed) === 'script', 'sets start as 대본 (script)');
check((await one('select set_kind($1,$2,$3,$4)', [bu.token, null, ed, 'talk'])).error === 'forbidden', "others cannot move someone's set");
check((await one('select set_kind($1,$2,$3,$4)', [ja.token, null, ed, 'nope'])).error === 'bad_kind', 'only script or talk');
check((await one('select set_kind($1,$2,$3,$4)', [ja.token, null, ed, 'talk'])).ok && await kindOf(ed) === 'talk', 'owner moves a set to 회화');
check((await one('select set_kind($1,$2,$3,$4)', [bu.token, ADMIN, ed, 'script'])).ok && await kindOf(ed) === 'script', 'admin can move it back');
const kf = (await newFolder(ja.token, '회화 폴더', 'private')).id;
await one('select update_set($1,$2,$3::jsonb)', [ed, ja.token, JSON.stringify({ folder_id: kf })]);
check((await one('select set_folder_kind($1,$2,$3)', [bu.token, kf, 'talk'])).error === 'forbidden', "others cannot move someone's folder");
check((await one('select set_folder_kind($1,$2,$3)', [ja.token, kf, 'talk'])).ok && (await one('select list_folders($1)', [ja.token])).find((f) => f.id === kf).kind === 'talk' && await kindOf(ed) === 'talk', 'moving a folder moves the sets inside it');
await one('select update_set($1,$2,$3::jsonb)', [ed, ja.token, JSON.stringify({ folder_id: null })]);
check((await one('select save_order($1,$2,$3)', [ja.token, 'talk:' + S1, [sk1]])).ok && (await one('select save_pins($1,$2,$3,$4)', [ja.token, ADMIN, 'talk:' + S1, [sk1]])).ok, '회화 top list has its own order and pins');
await one('select save_pins($1,$2,$3,$4)', [ja.token, ADMIN, 'talk:' + S1, []]);

console.log('looking around without logging in');
const gIds = async (tok = null) => (await one('select list_sets($1)', [tok])).map((r) => r.title);
const gFolders = async () => (await one('select list_folders($1)', [null])).map((f) => f.title);
const g = await gIds();
check(g.includes('pub') && !g.includes('priv') && !g.includes('part') && !g.includes('edit me'), 'guests see only public sets');
check((await one('select list_sets($1)', [null])).every((r) => !r.shared_with_me), 'nothing marked shared for guests');
check((await gIds(cy.token)).includes('pub') && !(await gIds(cy.token)).includes('priv'), 'a signed-in non-member sees the same');
const gf = (await newFolder(ja.token, '공개 폴더', 'public')).id;
const inGf = await mk('private set in public folder (guest)', 'private');
await one('select update_set($1,$2,$3::jsonb)', [inGf, ja.token, JSON.stringify({ folder_id: gf })]);
check((await gIds()).includes('private set in public folder (guest)') && (await gFolders()).includes('공개 폴더'), 'public folders and their sets are visible to guests');
await one('select save_folder($1,$2,$3,$4)', [ja.token, gf, '공개 폴더', 'private']);
check(!(await gIds()).includes('private set in public folder (guest)') && !(await gFolders()).includes('공개 폴더'), 'a private folder hides its sets from guests');
const gdel = await mk('deleted public', 'public');
await one(`select update_set($1,$2,'{"deleted":true}'::jsonb)`, [gdel, ja.token]);
check(!(await gIds()).includes('deleted public'), 'sets in the trash are not shown to guests');
check(String(await one('select create_set($1::jsonb,$2)', [JSON.stringify({ title: 'x', script: 'x', space_id: S1 }), null])).startsWith('ERR'), 'guests cannot add sets');
check(String(await one('select create_set($1::jsonb,$2)', [JSON.stringify({ title: 'x', script: 'x', space_id: S2 }), cy.token])).includes('no_space'), 'adding a set needs joining the space first');

console.log('existing data moves into the first space (one time)');
const old = new PGlite({ extensions: { pgcrypto } });
const o = helpers(old);
await old.exec(STUB);
const before = migrations.filter((f) => f < '20261127000000');
for (const f of before) await old.exec(sqlOf(f));
await old.exec(`update settings set join_code = 'oldcode' where id = 1`);
const oa = await o.one(`select sign_up('anna','Anna','secret1','oldcode')`);
const oset = await o.one('select create_set($1::jsonb,$2)', [JSON.stringify({ title: 'old set', script: 'x', visibility: 'public' }), oa.token]);
const ofo = (await o.one('select save_folder($1,null,$2,$3)', [oa.token, 'old folder', 'public'])).id;
for (const f of migrations) await old.exec(sqlOf(f));
const sp = await o.one('select list_spaces($1,$2)', [oa.token, null]);
check(sp.length === 1 && sp[0].name === '기본 공간', 'existing members land in 기본 공간');
check((await o.one('select list_sets($1)', [oa.token])).some((r) => r.id === oset && r.space_id === sp[0].id), 'existing sets moved into it');
check((await o.one('select list_folders($1)', [oa.token])).some((f) => f.id === ofo && f.space_id === sp[0].id), 'existing folders moved into it');
check((await o.one(`select join_code from spaces`)) === 'oldcode' && (await o.one('select join_code from settings')) === null, 'old sign-up code becomes the space code; sign-up is open');
const late = await o.one(`select sign_up('late','Late','secret1',null)`);
for (const f of migrations) await old.exec(sqlOf(f));
const ls = await o.one('select list_spaces($1)', [late.token]);
check((await o.one('select count(*)::int from spaces')) === 1 && ls.length === 1 && !ls[0].member, 're-running does not add spaces or members');

console.log(failures.length ? `\nFAILED: ${failures.join(', ')}` : '\nall checks passed');
process.exit(failures.length ? 1 : 0);
