const [url = "", topic = "", countText = "3", secondsText = "10"] = process.argv.slice(2);
const count = Number(countText);
const sockets: WebSocket[] = [];
let bytes = 0;
let frames = 0;
for (let index = 0; index < count; index++) {
  const socket = new WebSocket(url);
  let ready = false;
  socket.addEventListener("open", () => {
    socket.send(
      JSON.stringify({ t: "hello", proto: [1, 1], build: "gate", subs: [{ topic: "sidebar" }, { topic }] }),
    );
  });
  socket.addEventListener("message", (event) => {
    const text = String(event.data);
    if (!ready) {
      const frame = JSON.parse(text) as { t?: string; topic?: string; kind?: string };
      ready = frame.t === "ev" && frame.topic === topic && frame.kind === "state";
      return;
    }
    bytes += Buffer.byteLength(text);
    frames += 1;
  });
  sockets.push(socket);
}
await Bun.sleep(Number(secondsText) * 1000);
console.log(JSON.stringify({ bytes, frames }));
for (const socket of sockets) {
  socket.close();
}
process.exit(0);
