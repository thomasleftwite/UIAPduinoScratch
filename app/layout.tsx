import type {Metadata} from 'next';
import {Plus_Jakarta_Sans, DM_Sans, JetBrains_Mono} from 'next/font/google';
import './globals.css';

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-display',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '700'],
  variable: '--font-sans',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
});

export const metadata: Metadata = {
  title: 'UIAPduinoScratch — CH32V003 汎用バイトコードVM 統合開発ワークベンチ',
  description:
    'Xcratch / Scratch 3.0 ブロックプログラムを汎用ASTトランスパイラと極小バイトコードVMでUIAPduino (CH32V003) へ直接書き込み自律動作させる統合開発環境',
  openGraph: {
    title: 'UIAPduinoScratch',
    description:
      'Xcratch / Scratch 3.0 向け CH32V003 汎用スタックマシンVM・ASTトランスパイラ・WebUSB/WebSerial書き込み環境',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'UIAPduinoScratch',
    description:
      'Xcratch / Scratch 3.0 向け CH32V003 汎用スタックマシンVM・ASTトランスパイラ・WebUSB/WebSerial書き込み環境',
  },
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return (
    <html
      lang="ja"
      className={`${plusJakarta.variable} ${dmSans.variable} ${jetbrainsMono.variable}`}
    >
      <body
        className="bg-slate-50 text-slate-900 font-sans antialiased selection:bg-teal-700 selection:text-white"
        suppressHydrationWarning
      >
        {children}
      </body>
    </html>
  );
}
