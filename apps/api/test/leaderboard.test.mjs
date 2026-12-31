import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { openPlatformDatabase } from '@memeify/database';
import { buildApi } from '../dist/app.js';
import { communityRoutes } from '../dist/community.js';
import { leaderboard } from '../dist/leaderboard.js';

function open() {
  return openPlatformDatabase({ connectionString: process.env.DATABASE_URL, max: 8,
    statementTimeoutMs: 5000, onBackgroundError: error => assert.fail(error) });
}

test('one creator unlock, atomic reactions across posts, and private live standings', async t => {
  const db = open();
  const app = buildApi({ database: db });
  const ids = Array.from({length: 15}, () => randomUUID());
  const [creator] = ids;
  const posts = [randomUUID(),randomUUID()];
  const inbox = new Map();
  const tokens = ids.map(() => randomUUID().replaceAll('-','').repeat(2));
  t.after(async () => {
    try {
      await db.pool.query('delete from posts where id=any($1)',[posts]);
      await db.pool.query('delete from accounts where id=any($1)',[ids]);
    } finally { await app.close(); }
  });
  await app.register(async scope => communityRoutes(scope,{ pool:db.pool,secure:false,dataDir:tmpdir(),
    processMedia:false,listCategories:db.listCategories, mailer:async (email,code) => { inbox.set(email,code); } }));
  for (const [i,id] of ids.entries()) {
    await db.pool.query(`insert into accounts(id,handle,login_id,password,mailbox_key)
      values ($1,$2::text,$2::text,'test',$3)`,[id,'qa'+id.slice(0,8),i===14 ? null : id]);
    await db.pool.query('insert into sessions values ($1,$2,$3)',[
      createHash('sha256').update(tokens[i]).digest('hex'),id,Date.now()+90000]);
  }
  for (const id of posts) await db.pool.query(`insert into posts(id,title,community,author_account,author,body,kind,media,alt,tags,created_at)
    values ($1,'Leaderboard test','animals',$2,'creator','','image','/qa.jpg','','',0)`,[id,creator]);
  const update = (post, actor, mode, value, extra={}) => app.inject({ method:'PUT',url:`/api/posts/${post}/${mode}`,
    headers:{ cookie:'memeify_session='+tokens[actor],'x-memeify-request':'1',...extra },
    payload:mode==='vote' ? {value} : {saved:value} });
  const board = async (signed=true) => {
    const res = await app.inject({ url:'/api/leaderboard',headers:signed ? {cookie:'memeify_session='+tokens[0]} : {} });
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  };
  const profile = async (viewer) => (await app.inject({ url: `/api/profiles/${creator}`,
    headers: viewer == null ? {} : { cookie: 'memeify_session='+tokens[viewer] } })).json();
  const [a,b]=posts;
  const ok = async (...requests) => {
    for (const res of await Promise.all(requests)) assert.equal(res.statusCode,200,res.body);
  };
  assert.equal((await update(a,14,'vote',1)).statusCode,403);
  assert.equal((await update(a,1,'vote',1,{origin:'https://foreign.invalid'})).statusCode,403);
  await ok(update(a,0,'vote',1),update(b,1,'bookmark',true));
  await ok(...Array.from({length:5},(_,i)=>update(a,i+1,'vote',1)),
    ...Array.from({length:5},(_,i)=>update(b,i+1,'vote',1)));
  assert.equal((await board()).unlocked,false);
  assert.equal((await profile(0)).weeklyRank,null);
  await ok(...Array.from({length:5},(_,i)=>update(a,i+6,'vote',1)),update(a,10,'vote',1));
  assert.equal((await board()).unlocked,true);
  assert.equal((await board()).mine,null);
  await ok(update(a,11,'vote',1),update(a,12,'vote',1),update(b,11,'vote',1),update(b,12,'vote',1),
    update(a,1,'bookmark',true),update(a,2,'bookmark',true),update(a,1,'bookmark',true));
  const mine = (await board()).mine;
  assert.deepEqual([mine.points,mine.moxies,mine.saves],[8,4,2]);
  assert.equal((await profile(0)).weeklyRank,mine.rank);
  assert.ok(!('weeklyRank' in await profile(1)));
  assert.ok(!('weeklyRank' in await profile()));
  await ok(update(a,1,'bookmark',false),update(b,1,'bookmark',false),update(a,1,'vote',0));
  assert.equal((await board()).mine.points,6);
  await ok(update(a,1,'bookmark',true),update(b,1,'bookmark',true),update(a,1,'vote',1),update(a,0,'bookmark',true));
  assert.equal((await board()).mine.points,8);
  await db.pool.query('update posts set hidden_at=1 where id=$1',[a]);
  assert.equal((await board()).mine.points,2);
  assert.equal((await update(a,13,'vote',1)).statusCode,404);
  await db.pool.query('update posts set hidden_at=null where id=$1',[a]);
  const guest = await board(false);
  assert.equal(guest.entries.find(entry => entry.id === creator)?.avatarId, (await profile()).avatarId);
  assert.equal(guest.mine,null);
  assert.equal(guest.unlocked,null);
  assert.equal(guest.entries.find(row=>row.id===creator).points,8);
  assert.deepEqual(Object.keys(mine).sort(),['handle','id','moxies','points','rank','saves']);
  const email = ids[14]+'@example.org';
  const mailbox = (route,actor,payload) => app.inject({ method:'POST',url:'/api/account/mailbox/'+route,payload,
    headers:{ cookie:'memeify_session='+tokens[actor],'x-memeify-request':'1' } });
  assert.equal((await mailbox('code',14,{email})).statusCode,200);
  const proof = {email,code:inbox.get(email)};
  assert.equal((await mailbox('verify',13,proof)).statusCode,400);
  assert.equal((await mailbox('verify',14,proof)).json().account.verified,true);
  assert.equal((await mailbox('verify',14,proof)).statusCode,400);
  await ok(update(a,14,'vote',1));
  assert.equal((await board()).mine.points,9);
});

test('the top 20 stays bounded and the viewer below the cutoff gets their personal rank', async () => {
  const db = open();
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    const ids = Array.from({length:22},()=>randomUUID());
    await client.query(`insert into accounts(id,handle,login_id,password)
      select id,'qa'||left(id::text,12),id::text,'test' from unnest($1::uuid[]) id`,[ids]);
    await client.query(`insert into posts(id,title,community,author_account,author,body,kind,media,alt,tags,created_at)
      select id::text,'Rank test','animals',id,'qa','','image','/qa.jpg','','',0 from unnest($1::uuid[]) id`,[ids.slice(0,21)]);
    await client.query(`insert into board_actions(post,actor,kind,earned_at,active)
      select id::text,$2,case when id=$3 then 'moxie' else 'save' end,now(),true from unnest($1::uuid[]) id`,
      [ids.slice(0,21),ids[21],ids[20]]);
    const board = await leaderboard(client,ids[20]);
    assert.equal(board.entries.length,20);
    assert.ok(board.entries.every(entry=>entry.rank===1 && entry.points===2));
    assert.deepEqual(board.entries.map(entry=>entry.id),ids.slice(0,20).sort());
    assert.equal(board.mine.rank,21);
    assert.equal(board.mine.points,1);
  } finally { await client.query('rollback'); client.release(); await db.close(); }
});

test('a cutoff freezes tied winners before a hide, and settling twice keeps the snapshot', async () => {
  const db=open();
  const client=await db.pool.connect();
  try {
    await client.query('begin');
    const actors = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const posts = [randomUUID(), randomUUID()];
    for (const id of actors) await client.query(`insert into accounts(id,handle,login_id,password)
      values ($1,$2::text,$2::text,'test')`,[id,'qa'+id.slice(0,8)]);
    const window = await client.query(`select date_trunc('week',now() at time zone 'Asia/Kolkata')
      at time zone 'Asia/Kolkata' as cutoff`);
    const hi = window.rows[0].cutoff;
    await client.query(`insert into board_periods values ('week',$1::timestamptz-interval '7 days',$1,null)
      on conflict(kind,starts_at) do update set winners=null`,[hi]);
    for (const [i,id] of posts.entries()) {
      await client.query(`insert into posts(id,title,community,author_account,author,body,kind,media,alt,tags,created_at)
        values ($1,'Cutoff test','animals',$2,'creator','','image','/qa.jpg','','',0)`,[id,actors[i]]);
      await client.query(`insert into board_actions values ($1,$2,'save',$3::timestamptz-interval '1 second',true)`,[id,actors[2],hi]);
    }
    const monthly = (await client.query(`select (date_trunc('month',now() at time zone 'Asia/Kolkata') - interval '1 month')
      at time zone 'Asia/Kolkata' as lo, date_trunc('month',now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' as hi`)).rows[0];
    await client.query(`insert into board_periods values ('month',$1,$2,null)
      on conflict(kind,starts_at) do update set winners=null`,[monthly.lo,monthly.hi]);
    const monthPost = randomUUID();
    await client.query(`insert into posts(id,title,community,author_account,author,body,kind,media,alt,tags,created_at)
      values ($1,'Month test','animals',$2,'creator','','image','/qa.jpg','','',0)`,[monthPost,actors[3]]);
    await client.query(`insert into board_actions select $1,$2,k,$3::timestamptz+interval '1 day',true
      from (values ('moxie'),('save')) types(k)`,[monthPost,actors[2],monthly.lo]);
    await client.query('update posts set hidden_at=1 where id=$1',[posts[0]]);
    const snapshot = async () => (await client.query("select winners from board_periods where kind='week' and ends_at=$1",[hi])).rows[0].winners;
    const winners=await snapshot();
    assert.deepEqual(winners.map(w=>w.id).sort(),actors.slice(0,2).sort());
    assert.ok(winners.every(w=>w.rank===1 && w.points===2));
    await client.query('select board_prepare()');
    assert.deepEqual(await snapshot(),winners);
    const archive = (await leaderboard(client,null)).winners;
    assert.deepEqual(archive.week.entries,winners);
    assert.deepEqual(archive.month.entries.map(w=>[w.id,w.points]),[[actors[3],3]]);
  } finally { await client.query('rollback'); client.release(); await db.close(); }
});
