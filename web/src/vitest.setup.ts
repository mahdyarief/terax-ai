import { configure } from "@solidjs/testing-library";

// Tests wait for lazily imported chunks. On a busy machine that took up to
// 7.2 s, so the default of 1 s failed at random. Absence is never awaited.
configure({ asyncUtilTimeout: 10_000 });
