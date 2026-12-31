-- 来園レポート（ユーザー投稿）2026-12-28
-- 読み書きは Worker（service_role）だけが行う。anon からは一切触れない（RLS有効・ポリシーなし）。
begin;

create table if not exists public.visit_reports (
  id           uuid primary key default gen_random_uuid(),
  baby_id      uuid not null references public.babies(id) on delete cascade,
  nickname     text not null check (char_length(nickname) between 1 and 20),
  visited_on   date,
  body         text not null check (char_length(body) between 10 and 400),
  photo_path   text,
  status       text not null default 'public' check (status in ('public','pending','hidden')),
  reviewed     boolean not null default false,  -- 運営者が「公開」にした投稿。通報では自動非表示にしない
  report_count integer not null default 0,
  delete_hash  text not null,                   -- 投稿者本人が消すための合言葉のハッシュ
  ip_hash      text not null,                   -- 日替わりハッシュ（連投防止用。IPアドレスは保存しない）
  created_at   timestamptz not null default now()
);

create index if not exists visit_reports_baby_idx on public.visit_reports (baby_id, status, created_at desc);
create index if not exists visit_reports_ip_idx   on public.visit_reports (ip_hash);
create index if not exists visit_reports_new_idx  on public.visit_reports (created_at desc);

alter table public.visit_reports enable row level security;
revoke all on public.visit_reports from anon, authenticated;
grant all on public.visit_reports to service_role;

-- 写真置き場（非公開）。表示は Worker 経由なので、削除・非表示がすぐ効く
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('visit-photos', 'visit-photos', false, 1572864, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 1572864, allowed_mime_types = array['image/jpeg'];

commit;
