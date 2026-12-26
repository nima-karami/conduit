import { finishScenario } from '../../harness.mjs';
import { removeGuest, withSharedMachine } from '../../helpers/people.mjs';

let code = 0;
try {
  await withSharedMachine('remove-person', removeGuest);
} catch (error) {
  console.error(error);
  code = 1;
}
await finishScenario(code);
