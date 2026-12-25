import { NextResponse } from 'next/server';
import { handleProxyRequest } from '@/lib/proxy-handlers';
import type { AdFilterLevel } from '@/lib/m3u8';

function parseAdLevel(value: string | null): AdFilterLevel {
  return value === 'conservative' || value === 'aggressive' ? value : 'balanced';
}

export const runtime = 'nodejs';

/**
 * 查询串形式的通用代理：/api/proxy?url=<encodeURIComponent(target)>。
 * 查询串不参与网关路径归一化（EdgeOne 等会把路径里的 %2F 解码成 /），
 * 全平台行为一致；旧路径形式 /api/proxy/<encoded> 仍由 [url] 路由兼容。
 */
export async function GET(req: Request) {
  const searchParams = new URL(req.url).searchParams;
  const targetUrl = searchParams.get('url');
  if (!targetUrl) return new NextResponse('缺少 url 参数', { status: 400 });
  return handleProxyRequest(
    req,
    targetUrl,
    searchParams.get('adFilter') === '1',
    searchParams.get('adContext') || undefined,
    parseAdLevel(searchParams.get('adLevel'))
  );
}
