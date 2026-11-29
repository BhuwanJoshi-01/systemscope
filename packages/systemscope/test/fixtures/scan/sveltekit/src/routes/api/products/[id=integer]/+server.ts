import { json } from '@sveltejs/kit';

export async function GET({ params }) {
  return json({ id: params.id });
}

export async function DELETE() {
  return new Response(null, { status: 204 });
}

export async function fallback({ request }) {
  return new Response(`No ${request.method} here`, { status: 405 });
}
