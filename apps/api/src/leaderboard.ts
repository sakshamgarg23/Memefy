import type { Pool } from './posts.js';

type Client = Pick<Pool, 'query'>;

export async function recordEngagement(client: Client, post: string, creator: string | null,
  actor: string, kind: 'moxie' | 'save', active: boolean) {
  if (!creator || actor === creator) return;
  const { rows: [clock] } = await client.query('select board_prepare()::text as moment');
  const { rows: [owner] } = await client.query('select board_unlocked,mailbox_key is not null as verified from accounts where id=$1', [creator]);
  if (active) {
    await client.query(`insert into board_actions(post,actor,kind,earned_at,active) values ($1,$2,$3,$4,true)
      on conflict(post,actor,kind) do update set active=true`,
      [post, actor, kind, owner.board_unlocked && owner.verified ? clock.moment : null]);
  } else {
    await client.query('update board_actions set active=false where post=$1 and actor=$2 and kind=$3', [post,actor,kind]);
  }
  if (!owner.board_unlocked && active && kind === 'moxie') {
    await client.query(`update accounts set board_unlocked=true where id=$1 and
      (select count(*) from (select 1 from board_actions e join accounts a on a.id=e.actor
       where e.post=$2 and e.kind='moxie' and e.active and a.mailbox_key is not null limit 10) voters)=10`, [creator,post]);
  }
}

export async function leaderboard(pool: Client, viewer: string | null) {
  // The common read path takes no write lock. Only the first read after a cutoff
  // needs to settle outstanding windows if a scoring write hasn't already done so.
  const read = () => pool.query(`
    with windows as (
      select k, date_trunc(k,now() at time zone 'Asia/Kolkata') as local_start, step
      from (values ('week',interval '1 week'),('month',interval '1 month')) w(k,step)
    ), week as (
      select local_start at time zone 'Asia/Kolkata' as lo,
        (local_start+step) at time zone 'Asia/Kolkata' as hi from windows where k='week'
    ), ranked as materialized (
      select r.* from week cross join lateral board_ranks(lo,hi) r
    ), recent as (
      select w.k, (w.local_start-w.step) at time zone 'Asia/Kolkata' as lo,
        w.local_start at time zone 'Asia/Kolkata' as hi from windows w
    )
    select exists(select 1 from board_periods where winners is null and ends_at<=now()) as unsettled,
      now() as "updatedAt", lo as "startsAt",hi as "endsAt",
      coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.id) from
        (select r.*, a.avatar_id::text as "avatarId" from ranked r join accounts a on a.id=r.id
         order by r.rank,r.id limit 20) t),'[]') as entries,
      (select to_jsonb(r) from ranked r where r.id=$1) as mine,
      (select board_unlocked from accounts where id=$1) as unlocked,
      (select jsonb_object_agg(k,jsonb_build_object('startsAt',r.lo,'endsAt',r.hi,'entries',
         coalesce((select jsonb_agg(case when a.id is null then win else win || jsonb_build_object('handle',a.handle) end order by win->>'id')
           from jsonb_array_elements(b.winners) win left join accounts a on a.id=(win->>'id')::uuid),'[]'::jsonb)))
       from recent r left join board_periods b on b.kind=r.k and b.starts_at=r.lo) as winners
    from week`, [viewer]);
  let result = await read();
  if (result.rows[0].unsettled) {
    await pool.query('select board_prepare()');
    result = await read();
  }
  const { unsettled: _settled, ...board } = result.rows[0];
  return board;
}
