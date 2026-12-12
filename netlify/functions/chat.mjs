export default async (req, context) => {
  if (req.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  }

  try {
    const body = await req.json();
    const apiKey = Netlify.env.get("GROQ_API_KEY") || Netlify.env.get("OPENAI_API_KEY");
    const model =
      Netlify.env.get("GROQ_MODEL") ||
      Netlify.env.get("OPENAI_MODEL") ||
      "openai/gpt-oss-20b";

    if (!apiKey) {
      return Response.json(
        { error: "GROQ_API_KEY is not configured." },
        { status: 503 }
      );
    }

    const messages = Array.isArray(body.messages)
      ? body.messages
      : body.prompt
      ? [{ role: "user", content: String(body.prompt) }]
      : [];

    if (!messages.length) {
      return Response.json({ error: "No messages provided." }, { status: 400 });
    }

    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      return Response.json(
        { error: data?.error?.message || `Groq request failed (${response.status}).` },
        { status: response.status }
      );
    }

    const answer = data?.choices?.[0]?.message?.content?.trim() || "";
    return Response.json({ answer }, { status: 200 });
  } catch (err) {
    return Response.json({ error: "Failed to reach AI service." }, { status: 502 });
  }
};

export const config = {
  path: "/api/chat",
};