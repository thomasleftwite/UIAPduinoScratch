import {NextRequest, NextResponse} from 'next/server';
import {
  PREBUILT_VM_META,
  PREBUILT_VM_BIN_BASE64,
  buildIntelHex,
  decodePrebuiltVmBinary,
} from '@/lib/firmware/prebuilt-vm';

export const dynamic = 'force-dynamic';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function OPTIONS() {
  return new NextResponse(null, {status: 204, headers: CORS_HEADERS});
}

export async function GET(req: NextRequest) {
  const format = req.nextUrl.searchParams.get('format') || 'bin';
  const bin = decodePrebuiltVmBinary();

  if (format === 'json') {
    return NextResponse.json(
      {
        ...PREBUILT_VM_META,
        base64: PREBUILT_VM_BIN_BASE64,
      },
      {headers: CORS_HEADERS},
    );
  }

  if (format === 'hex') {
    const hex = buildIntelHex(bin, PREBUILT_VM_META.baseAddress);
    return new NextResponse(hex, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${PREBUILT_VM_META.hexFileName}"`,
        'Cache-Control': 'no-cache',
      },
    });
  }

  return new NextResponse(Buffer.from(bin), {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${PREBUILT_VM_META.fileName}"`,
      'Cache-Control': 'no-cache',
    },
  });
}
