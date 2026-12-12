// お問い合わせフォームの受け口（Cloudflare Pages Functions）
// POST /api/contact で受けた内容を、Notion の S＆S営業管理 > 見込み客 に1行追加する。
// Cloudflare Pages の環境変数 NOTION_TOKEN に Notion の内部インテグレーションのトークンを入れ、
// 見込み客のデータベースをそのインテグレーションに共有しておくこと。

interface Env {
  NOTION_TOKEN?: string;
  NOTION_DATABASE_ID?: string;
}

const DEFAULT_DATABASE_ID = 'a5b9e174f8d84d8ba2d825e143d5cebb';
const MAX_LEN = 2000;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, MAX_LEN) : '');
const rich = (s: string) => (s ? [{ type: 'text', text: { content: s } }] : []);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

// 日本時間の今日の日付（YYYY-MM-DD）
const todayJst = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }): Promise<Response> => {
  if (!env.NOTION_TOKEN) return json({ ok: false, error: 'not_configured' }, 500);

  let data: Record<string, unknown>;
  try {
    data = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: 'bad_request' }, 400);
  }

  // スパム対策の隠し項目。人には見えない欄に入力があれば、受け付けたふりをして捨てる
  if (text(data.website)) return json({ ok: true });

  const lastName = text(data.last_name);
  const firstName = text(data.first_name);
  const company = text(data.company);
  const email = text(data.email);
  const phone = text(data.mobile);
  const city = text(data.city);
  const message = text(data.message);

  if (!lastName || !firstName || !company || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ ok: false, error: 'invalid' }, 400);
  }

  const properties: Record<string, unknown> = {
    氏名: { title: rich(`${lastName} ${firstName}`) },
    会社名: { rich_text: rich(company) },
    メール: { email },
    問い合わせ内容: { rich_text: rich(message) },
    市区郡: { rich_text: rich(city) },
    問い合わせ日: { date: { start: todayJst() } },
    流入元: { select: { name: 'Webサイト問い合わせ' } },
    状況: { select: { name: '未対応' } },
  };
  if (phone) properties['電話'] = { phone_number: phone };

  const res = await fetch('https://api.notion.com/v1/pages', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.NOTION_TOKEN}`,
      'Notion-Version': '2022-06-28',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ parent: { database_id: env.NOTION_DATABASE_ID || DEFAULT_DATABASE_ID }, properties }),
  });

  if (!res.ok) {
    console.error('Notion API error', res.status, await res.text());
    return json({ ok: false, error: 'notion_error' }, 502);
  }
  return json({ ok: true });
};
