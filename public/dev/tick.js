// A worker's timer goes on in a tab nobody sees, where the page's own are slowed to one a second and then one a minute
// (unseen.js).
setInterval(() => postMessage(0), 20);
