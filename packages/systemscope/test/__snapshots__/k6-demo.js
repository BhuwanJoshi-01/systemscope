// k6 script exported by SystemScope from Demo Shop, for the local environment.
// Run it with: k6 run <this file>
import http from "k6/http";
import { check } from "k6";

export const options = {
  scenarios: {
    "catalogue-load": { executor: "ramping-arrival-rate", exec: "run_catalogue_load", startRate: 0, timeUnit: "1s", preAllocatedVUs: 50, maxVUs: 50, stages: [{ target: 50, duration: "3s" }, { target: 50, duration: "12s" }] },
  },
  thresholds: {
    "http_req_duration{scenario:catalogue-load}": ["p(95)<=150"],
    "http_req_failed{scenario:catalogue-load}": ["rate<=0.01"],
  },
};

// Signs in once; what it returns is given to every call.
export function setup() {
  const session = {};
  return session;
}

// catalogue-load: GET /products
export function run_catalogue_load(session) {
  const res = http.request("GET", `http://127.0.0.1:4401/products?page=1`, null, { headers: {}, tags: { name: "GET /products" } });
  check(res, { "answers below 400": (r) => r.status < 400 });
}
