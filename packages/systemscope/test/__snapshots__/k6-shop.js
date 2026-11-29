// k6 script exported by SystemScope from shop, for the local environment.
// Run it with: k6 run -e PARTNER_TOKEN=… -e SHOP_PASSWORD=… -e TOTP_FILE_SECRETS_TOTP_JSON_SECRET=… <this file>
// Note: ${totp:file:secrets/totp.json#/secret} cannot be read by k6: pass it with -e TOTP_FILE_SECRETS_TOTP_JSON_SECRET=… (a one-time code).
// Note: GET /search allows 60 requests per 60s: 5 per second is over it, so most calls will be refused.
// Note: smoke is not a load test in this manifest, so it is left out.
import http from "k6/http";
import { check, sleep } from "k6";
import { Rate } from "k6/metrics";

// Runs of a flow that stopped at a step that did not answer as expected.
const runsFailed = new Rate("runs_failed");

export const options = {
  scenarios: {
    "catalogue": { executor: "ramping-arrival-rate", exec: "run_catalogue", startRate: 0, timeUnit: "1s", preAllocatedVUs: 50, maxVUs: 50, stages: [{ target: 50, duration: "5s" }, { target: 50, duration: "15s" }] },
    "journey": { executor: "constant-vus", exec: "run_journey", vus: 2, duration: "10s" },
    "product": { executor: "constant-vus", exec: "run_product", vus: 10, duration: "30s" },
    "search": { executor: "constant-arrival-rate", exec: "run_search", rate: 5, timeUnit: "1s", duration: "10s", preAllocatedVUs: 3, maxVUs: 3 },
  },
  thresholds: {
    "http_req_duration{scenario:catalogue}": ["p(95)<=150"],
    "http_req_failed{scenario:catalogue}": ["rate==0"],
    "runs_failed{scenario:journey}": ["rate==0"],
    "http_req_duration{scenario:product}": ["p(95)<=150"],
    "http_req_failed{scenario:product}": ["rate<=0.01"],
    "http_req_duration{scenario:search}": ["p(95)<=375"],
    "http_req_failed{scenario:search}": ["rate==0"],
  },
};

// Signs in once; what it returns is given to every call.
export function setup() {
  const session = {};
  // shopper: signs in once; every virtual user shares the session.
  session["shopper"] = {};
  {
    const res1 = http.request("POST", `http://127.0.0.1:4001/auth/login`, JSON.stringify({ "email": "load@example.com", "password": __ENV.SHOP_PASSWORD }), { headers: { "Content-Type": "application/json" } });
    check(res1, { "shopper step 1 answers below 400": (r) => r.status < 400 });
    session["shopper"].pending = res1.json("data.pending");
    session["shopper"].trace = res1.headers["X-Request-Id"];
  }
  {
    const res2 = http.request("POST", `http://127.0.0.1:4001/auth/totp`, JSON.stringify({ "pending": session["shopper"].pending, "code": __ENV.TOTP_FILE_SECRETS_TOTP_JSON_SECRET }), { headers: { "Content-Type": "application/json" } });
    check(res2, { "shopper step 2 answers below 400": (r) => r.status < 400 });
    session["shopper"].token = res2.json("token");
  }
  return session;
}

// catalogue: GET /products
export function run_catalogue(session) {
  const res = http.request("GET", `http://127.0.0.1:4001/products`, null, { headers: {}, tags: { name: "GET /products" } });
  check(res, { "answers below 400": (r) => r.status < 400 });
}

// journey: every step of the browse flow, in order
export function run_journey(session) {
  const steps = {};
  let res;
  // step-1: GET /products
  res = http.request("GET", `http://127.0.0.1:4001/products`, null, { headers: {}, tags: { name: "GET /products" } });
  if (!check(res, { "journey: step-1 answers as expected": (r) => r.status < 400 })) { runsFailed.add(1); return; }
  runsFailed.add(0);
}

// product: GET /products/{id}
export function run_product(session) {
  const res = http.request("GET", `http://127.0.0.1:4001/products/DEMO%201`, null, { headers: { "Authorization": `Bearer ${session["shopper"].token}` }, tags: { name: "GET /products/{id}" }, timeout: 5000 });
  check(res, { "answers below 400": (r) => r.status < 400 });
}

// search: GET /search
export function run_search(session) {
  const res = http.request("GET", `http://127.0.0.1:4001/search?q=red%20shoes&region=eu&at=${encodeURIComponent(new Date().toISOString())}`, null, { headers: { "Authorization": `Bearer ${__ENV.PARTNER_TOKEN}` }, tags: { name: "GET /search" } });
  check(res, { "answers below 400": (r) => r.status < 400 });
}
