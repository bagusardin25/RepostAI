import { isOperator, operatorKeyRequired } from "../lib/access.js";
import { json } from "../lib/http.js";

/** Tells the page whether this browser holds the operator key. */
export async function GET(request) {
  return json({ operator: isOperator(request), operatorKeyRequired: operatorKeyRequired() });
}
