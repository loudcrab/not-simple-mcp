// Not Simple MCP v2.3 — Optional Gemini Semantic Find Fallback
export interface LlmFindRequest {
  query: string;
  pageContent: string;
  url?: string;
  title?: string;
}

export interface LlmFindMatch {
  ref: string;
  role: string;
  name: string;
  reason: string;
  score?: number;
}

export async function runSemanticFindWithGemini(req: LlmFindRequest): Promise<LlmFindMatch[]> {
  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.NSM_LLM_API_KEY ||
    '';

  if (!apiKey || !req.pageContent) {
    return [];
  }

  const model = process.env.NSM_FIND_MODEL || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = `You are a browser accessibility element locator for Not Simple MCP.
Given the page's accessibility tree (where elements have [ref_N] identifiers) and the user's search query, return up to 10 best matching elements as JSON.

Page URL: ${req.url || ''}
Page Title: ${req.title || ''}
Search Query: "${req.query}"

Accessibility Tree:
${req.pageContent.slice(0, 35000)}

Return ONLY valid JSON matching:
{"matches": [{"ref": "ref_12", "role": "button", "name": "Submit", "reason": "Matches submit button"}]}`;

  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!resp.ok) return [];
    const data = (await resp.json()) as any;
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) return [];
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed?.matches)) {
      return parsed.matches.slice(0, 20);
    }
    return [];
  } catch {
    return [];
  }
}
