import { assert, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import * as AcpSchema from "effect-acp/schema";

import { extractOmpElicitationForm } from "./elicitation.ts";

const decodeRequest = Schema.decodeUnknownSync(AcpSchema.CreateElicitationRequest);
const formRequest = (requestedSchema: unknown) =>
  decodeRequest({ sessionId: "sess-1", mode: "form", message: "Answer", requestedSchema });

// The shape OMP's ask dialog sends: a choice `q<n>` beside a free-text `q<n>__other`.
const approveCommit = formRequest({
  type: "object",
  properties: {
    q0: {
      type: "string",
      title: "Approve this exact code-only commit?",
      description: "Safety-hook false positive",
      oneOf: [
        { const: "Approve", title: "Approve", description: "Commit the verified fix." },
        { const: "Hold", title: "Hold" },
      ],
      default: "Approve",
    },
    q0__other: { type: "string", title: "Other (type your own)" },
  },
});

describe("extractOmpElicitationForm", () => {
  // regression: #23505 OMP header and question were swapped
  it("asks the title as the question under the description's header", () => {
    const form = extractOmpElicitationForm(approveCommit);

    assert.deepEqual(form?.questions, [
      {
        id: "q0",
        header: "Safety-hook false positive",
        question: "Approve this exact code-only commit?",
        options: [
          { label: "Approve", value: "Approve", description: "Commit the verified fix." },
          { label: "Hold", value: "Hold", description: "Hold" },
        ],
      },
    ]);
  });

  it("sends a listed choice under its question and a typed answer under its companion", () => {
    const form = extractOmpElicitationForm(approveCommit);

    assert.deepEqual(form?.respond({ q0: "Approve" }), {
      action: "accept",
      content: { q0: "Approve" },
    });
    assert.deepEqual(form?.respond({ q0: "Please wait" }), {
      action: "accept",
      content: { q0__other: "Please wait" },
    });
  });

  // regression: #43335 a choice the schema leaves optional could not be skipped
  it("leaves a skipped question out of the answer", () => {
    assert.deepEqual(extractOmpElicitationForm(approveCommit)?.respond({}), {
      action: "accept",
      content: {},
    });
  });

  it("cancels rather than send a blank answer", () => {
    assert.deepEqual(extractOmpElicitationForm(approveCommit)?.respond({ q0: "  " }), {
      action: "cancel",
    });
  });

  it("leaves forms of any other shape to the generic mapping", () => {
    assert.isUndefined(
      extractOmpElicitationForm(
        formRequest({ type: "object", properties: { name: { type: "string" } } }),
      ),
    );
    // A choice whose `__other` field is not the free-text companion is not OMP's ask dialog.
    assert.isUndefined(
      extractOmpElicitationForm(
        formRequest({
          type: "object",
          properties: {
            q0: {
              type: "string",
              title: "Ship it?",
              oneOf: [{ const: "Yes", title: "Yes" }],
            },
            q0__other: { type: "string", title: "Release notes" },
          },
        }),
      ),
    );
  });
});
