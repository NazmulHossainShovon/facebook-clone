import { NextRequest, NextResponse } from 'next/server';
import { getGoogleAccessToken } from '@/lib/auth';
import { convertWavToMp3 } from '@/lib/audio-converter';
import { isSignedIn, notSignedIn } from '@/lib/session';
import { DEFAULT_VOICE_NAME, DEFAULT_VOICE_PROMPT, FALLBACK_VOICE_PROMPT, speakable } from '@/lib/voice';

// Gemini-TTS sometimes refuses a harmless paragraph with this message; the
// same request usually works on a second try.
const isUsageRefusal = (status: number, data: { error?: { message?: string } }) =>
  status === 400 && /usage guidelines/i.test(data.error?.message ?? '');

export async function POST(req: NextRequest) {
  if (!isSignedIn(req)) return notSignedIn();
  try {
    const body = await req.json().catch(() => ({}));

    // Honorifics like (সা.) and ﷺ are written out so the voice says them properly.
    const text = speakable(String(body.input?.text ?? ''));
    if (!text) {
      return NextResponse.json(
        { error: { message: 'Input text is required to synthesize audio' } },
        { status: 400 }
      );
    }
    const prompt = body.input?.prompt ?? DEFAULT_VOICE_PROMPT;
    const audioEncoding = body.audioConfig?.audioEncoding ?? "LINEAR16";
    const pitch = body.audioConfig?.pitch ?? 0;
    const speakingRate = body.audioConfig?.speakingRate ?? 1;
    const languageCode = body.voice?.languageCode ?? "bn-bd";
    const modelName = body.voice?.modelName ?? "gemini-3.1-flash-tts-preview";
    const voiceName = body.voice?.name ?? DEFAULT_VOICE_NAME;

    const googlePayload = {
      audioConfig: {
        audioEncoding,
        pitch,
        speakingRate,
      },
      input: {
        prompt,
        text,
      },
      voice: {
        languageCode,
        modelName,
        name: voiceName,
      },
    };

    const token = await getGoogleAccessToken();
    const projectId = process.env.GOOGLE_CLOUD_PROJECT;

    const headers: Record<string, string> = {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (projectId) {
      headers['x-goog-user-project'] = projectId;
    }

    const send = async (payload: typeof googlePayload) => {
      const res = await fetch('https://texttospeech.googleapis.com/v1beta1/text:synthesize', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      return { res, data: await res.json().catch(() => ({})) };
    };

    // Try once more with the same prompt, then once with a plain prompt.
    let { res: googleResponse, data } = await send(googlePayload);
    if (isUsageRefusal(googleResponse.status, data)) ({ res: googleResponse, data } = await send(googlePayload));
    if (isUsageRefusal(googleResponse.status, data) && prompt !== FALLBACK_VOICE_PROMPT) {
      googlePayload.input.prompt = FALLBACK_VOICE_PROMPT;
      ({ res: googleResponse, data } = await send(googlePayload));
    }

    if (!googleResponse.ok) {
      return NextResponse.json(
        {
          error: data.error || {
            code: googleResponse.status,
            message: 'Failed to synthesize speech with Google Cloud TTS',
          },
          requestPayload: googlePayload,
        },
        { status: googleResponse.status }
      );
    }

    if (!data.audioContent) {
      return NextResponse.json(
        { error: { message: 'Google TTS returned no audio content', data } },
        { status: 500 }
      );
    }

    const rawBuffer = Buffer.from(data.audioContent, 'base64');
    let mp3Base64: string;

    if (audioEncoding === 'LINEAR16') {
      try {
        const mp3Buffer = convertWavToMp3(rawBuffer);
        mp3Base64 = mp3Buffer.toString('base64');
      } catch (conversionErr) {
        console.error('WAV to MP3 conversion error:', conversionErr);
        // Fallback: If conversion failed, provide original audio content
        mp3Base64 = data.audioContent;
      }
    } else {
      // If already MP3
      mp3Base64 = data.audioContent;
    }

    return NextResponse.json({
      success: true,
      audioContent: data.audioContent,
      mp3Content: mp3Base64,
      audioEncoding,
      requestPayload: googlePayload,
      stats: {
        rawSize: rawBuffer.length,
        mp3Size: Buffer.from(mp3Base64, 'base64').length,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown server error';
    console.error('Error in /api/synthesize:', error);
    return NextResponse.json(
      { error: { message } },
      { status: 500 }
    );
  }
}
