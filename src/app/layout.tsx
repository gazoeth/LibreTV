import type { Metadata, Viewport } from 'next';
import './globals.css';
import './tv.css';
import './experience.css';
import './tv-experience.css';
import { Providers } from '@/components/providers';

export const metadata: Metadata = {
  title: {
    default: 'FreeDY - 免费在线视频搜索与观看平台',
    template: '%s - FreeDY',
  },
  description:
    'FreeDY 提供影视搜索、来源比较、电视与广播目录及播放功能。请使用有权访问的内容，了解来源及隐私说明。',
  manifest: '/manifest.webmanifest',
  // 图标与门户站（LibreTV-portal）同一套：同一张 artwork 导出的多尺寸 + 根目录 favicon.ico 兜底。
  // 只声明单张 512 时，抓取端只能拿大图缩放，小尺寸下易糊、看起来「没填满」。
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '48x48' },
      { url: '/icons/icon-96.png', sizes: '96x96', type: 'image/png' },
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#07090b' },
    { media: '(prefers-color-scheme: light)', color: '#f4f5f0' },
  ],
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* 首屏前同步主题，避免亮暗闪烁 */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var t=localStorage.getItem('libretv-theme')||'dark';var d=t==='dark'||(t==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);}catch(e){}})()",
          }}
        />
        {/* Android TV WebView 通过专用 UA 标记启用遥控器界面；?tv=1 供本机预览。 */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "(function(){try{var p=new URLSearchParams(location.search);var tv=(navigator.userAgent||'').indexOf('FreeDYTV')!==-1||p.get('tv')==='1';if(tv){document.documentElement.setAttribute('data-fd-tv','true');if(p.get('focus')==='search')document.documentElement.setAttribute('data-fd-tv-search','true')}}catch(e){}})()",
          }}
        />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
