// The script of fit.html: `?drag=<state>` drags one page through every window shape (drag.js),
// `?smooth=<state>` measures its motions frame by frame (smooth.js), anything else sweeps (fit.js).
const asked = new URLSearchParams(location.search);
await import(asked.has("drag") ? "./drag.js" : asked.has("smooth") ? "./smooth.js" : "./fit.js");
