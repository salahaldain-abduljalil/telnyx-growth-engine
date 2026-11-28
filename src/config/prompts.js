// 20 fixed prompts: 5 coding, 5 reasoning, 5 JSON extraction, 5 summarization.
// Fixed + versioned so every run (and every provider) sees byte-identical input.
export const PROMPTS_VERSION = '1.0';

const coding = [
  'Write a Python function merge_intervals(intervals) that merges overlapping [start, end] intervals. Include type hints, a docstring, and state the time complexity.',
  'This JavaScript logs "3 3 3" instead of "0 1 2". Explain why and give two different fixes:\nfor (var i = 0; i < 3; i++) { setTimeout(() => console.log(i), 0); }',
  'Write a SQL query (PostgreSQL) returning the top 3 customers by total revenue within each region, from tables customers(id, name, region) and orders(id, customer_id, amount). Use a window function.',
  'Implement a TypeScript debounce<T extends (...args: any[]) => void>(fn: T, ms: number) with cancel() and flush() methods. Keep it under 40 lines.',
  'Implement an LRU cache class in Python with get(key) and put(key, value) in O(1), without using functools or OrderedDict. Add 3 unit-test-style asserts.',
];

const reasoning = [
  'A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. How much does the ball cost? Show your reasoning step by step.',
  'Three switches outside a closed room control three bulbs inside. You may enter the room only once. How can you determine which switch controls which bulb? Explain the logic.',
  'A service handles 400 requests/second with p99 latency 250 ms. Traffic doubles and p99 rises to 900 ms while CPU stays at 40%. List the three most likely bottlenecks and how you would confirm each.',
  'Alice is taller than Bob. Carol is shorter than Bob. Dana is taller than Alice but shorter than Eve. Order all five from shortest to tallest and justify each step.',
  'You can ship feature A (2 weeks, +3% retention) or feature B (5 weeks, +8% retention) with one engineer. Which should you build first? Give a short, structured argument including what extra data would change your mind.',
];

const json = [
  'Extract data as strict JSON with keys name, email, company, meeting_date (ISO 8601). Output JSON only.\n\n"Hey, it\'s Priya Raman from Northwind Labs. Reach me at priya.raman@northwindlabs.io. Can we meet on March 14th, 2025?"',
  'Return strict JSON: {"items":[{"sku":string,"qty":number,"unit_price":number}],"total":number}. JSON only.\n\n"Order: 3x KB-221 keyboards at $49.50 each, 2x MS-90 mice at $19.99 each, and 1x HD-7 hub for $34.00."',
  'Return strict JSON with keys severity (low|medium|high), component, summary, and customer_impact (boolean). JSON only.\n\n"At 02:14 UTC the payments-api began returning 502s for roughly 8% of checkout requests after a bad deploy of v3.4.1. Rolled back at 02:41. Some customers saw failed payments."',
  'Extract all dates and what they refer to as a JSON array of {"date":"YYYY-MM-DD","event":string}. JSON only.\n\n"The beta opened on 2024-09-02, the pricing change took effect on 2024-11-15, and general availability is planned for 2025-01-20."',
  'Convert this into strict JSON with keys language, framework, version, dependencies (array of strings). JSON only.\n\n"Built with TypeScript on Next.js 14.2; depends on zod, drizzle-orm and tailwindcss."',
];

const summarization = [
  'Summarize in exactly 2 sentences:\n\nStreaming responses let applications show output as the model generates it instead of waiting for the full completion. This lowers perceived latency because users see the first words quickly, even when total generation time is unchanged. It does add complexity: clients must parse event streams, handle partial output, and recover from connections that drop mid-response. Teams usually adopt streaming first for chat interfaces, where responsiveness matters most.',
  'Give 3 bullet points a busy engineer should remember:\n\nA cache stores copies of data closer to where it is needed. Read-heavy workloads benefit most because repeated requests skip the slow origin. The hard part is invalidation: stale data causes subtle bugs, so teams pick a time-to-live, explicit purge events, or both. Caches also hide origin failures for a while, which helps availability but can mask real problems until entries expire.',
  'Summarize for a non-technical manager in under 60 words:\n\nThe migration moves our job queue from a self-hosted broker to a managed service. Operational toil drops because upgrades and failover are handled by the vendor. Costs rise about 12% at current volume but the on-call burden shrinks. The cutover is planned in three phases with a rollback option at each step, and the first phase starts next sprint.',
  'Write a one-sentence TL;DR, then list 2 risks:\n\nThe team proposes replacing REST endpoints with a single GraphQL gateway. Clients would fetch exactly the fields they need, reducing over-fetching on mobile. However, the gateway becomes a critical shared component, query cost is harder to predict, and existing caching layers built around URLs will need rework.',
  'Summarize the key trade-off in one paragraph of at most 70 words:\n\nChoosing a larger model typically improves answer quality on hard reasoning and coding tasks, but each request costs more and responds more slowly. Smaller models are cheaper and faster, and on narrow, well-defined tasks the quality gap can be small. Many teams route easy requests to a small model and escalate only the difficult ones.',
];

const tag = (arr, category, prefix) => arr.map((text, i) => ({ id: `${prefix}${String(i + 1).padStart(2, '0')}`, category, text }));

export const PROMPTS = [
  ...tag(coding, 'coding', 'c'),
  ...tag(reasoning, 'reasoning', 'r'),
  ...tag(json, 'json', 'j'),
  ...tag(summarization, 'summarization', 's'),
];
