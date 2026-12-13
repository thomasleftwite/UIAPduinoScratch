import {NextResponse} from 'next/server';
import {generateXcratchExtensionMjs} from '@/lib/xcratch/extension-generator';

export async function GET() {
  const source = generateXcratchExtensionMjs();
  return new NextResponse(source, {
    status: 200,
    headers: {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store',
    },
  });
}
