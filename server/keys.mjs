import { token, digest } from './secrets.mjs';
const activation = token();
console.log('# Keep these values outside the repository. Back up DATA_KEY separately.');
console.log('DATA_KEY=' + token());
console.log('OWNER_SETUP_HASH=' + digest(activation));
console.log('# Owner activation code (enter once on /#activate, then discard): ' + activation);
