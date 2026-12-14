// お問い合わせフォームの受け口（Cloudflare Pages Functions）
// POST /api/contact で受けた内容を、Notion の S＆S営業管理 > 見込み客 に1行追加する。
// Cloudflare Pages の環境変数 NOTION_TOKEN に Notion の内部インテグレーションのトークンを入れ、
// 見込み客のデータベースをそのインテグレーションに共有しておくこと。
// 環境変数 RESEND_API_KEY があれば、Notion に入ったあと問い合わせ者へ受付の自動返信を Resend で送る。
// キーがない、または送信に失敗しても、問い合わせ自体は受け付けたものとして扱う。

interface Env {
  NOTION_TOKEN?: string;
  NOTION_DATABASE_ID?: string;
  RESEND_API_KEY?: string;
}

const AUTO_REPLY_FROM = 'S&S合同会社 <no-reply@mail.ss-and.com>';
const AUTO_REPLY_TO = 'ssakaino@ss-and.com';
const AUTO_REPLY_SUBJECT = '【S&S合同会社】お問い合わせを受け付けました';

const autoReplyBody = (p: { lastName: string; firstName: string; company: string; email: string; message: string }) =>
  [
    `${p.lastName} ${p.firstName} 様`,
    '',
    'この度はS&S合同会社へお問い合わせいただき、誠にありがとうございます。',
    '下記の内容で受け付けいたしました。担当者より2営業日以内にご連絡いたしますので、今しばらくお待ちください。',
    '',
    '──────────────────────',
    '■ お問い合わせ内容（受付控え）',
    `お名前：${p.lastName} ${p.firstName}`,
    `会社名：${p.company}`,
    `メール：${p.email}`,
    '',
    'ご相談内容：',
    p.message || '（記入なし）',
    '──────────────────────',
    '',
    '※本メールは自動でお送りしています。このメールにご返信いただくと担当者に届きます。',
    '※お心当たりのない場合は、お手数ですが本メールを破棄してください。',
    '',
    '────────────────────────────',
    'S&S合同会社',
    '〒150-0043 東京都渋谷区道玄坂1丁目10番8号 渋谷道玄坂東急ビル2F-C',
    'Web: https://ss-and.com',
    '────────────────────────────',
  ].join('\n');

const sendAutoReply = async (apiKey: string, to: string, body: string) => {
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: AUTO_REPLY_FROM, to: [to], reply_to: AUTO_REPLY_TO, subject: AUTO_REPLY_SUBJECT, text: body }),
    });
    if (!res.ok) console.error('Resend API error', res.status, await res.text());
  } catch (err) {
    console.error('Resend request failed', err);
  }
};

const DEFAULT_DATABASE_ID = 'a5b9e174f8d84d8ba2d825e143d5cebb';
const MAX_LEN = 2000;

const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, MAX_LEN) : '');
const rich = (s: string) => (s ? [{ type: 'text', text: { content: s } }] : []);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

// 日本時間の今日の日付（YYYY-MM-DD）
const todayJst = () => new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const onRequestPost = async ({
  request,
  env,
  waitUntil,
}: {
  request: Request;
  env: Env;
  waitUntil: (p: Promise<unknown>) => void;
}): Promise<Response> => {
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

  if (env.RESEND_API_KEY) {
    waitUntil(sendAutoReply(env.RESEND_API_KEY, email, autoReplyBody({ lastName, firstName, company, email, message })));
  }
  return json({ ok: true });
};
