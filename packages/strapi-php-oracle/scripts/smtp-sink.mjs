#!/usr/bin/env node
// An SMTP server that accepts every message and keeps none: the oracle's sendmail provider delivers
// here (devHost/devPort), so the confirmation and reset-password steps answer as a working mailer.
// usage: smtp-sink.mjs [port]
import { createServer } from "node:net";

const port = Number(process.argv[2] ?? 2525);
createServer((socket) => {
  let inData = false;
  let buffer = "";
  socket.write("220 oracle-sink ESMTP\r\n");
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    let end;
    while ((end = buffer.indexOf("\r\n")) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (inData) {
        if (line === ".") {
          inData = false;
          socket.write("250 OK\r\n");
        }
        continue;
      }
      const verb = line.slice(0, 4).toUpperCase();
      if (verb === "EHLO") socket.write("250-oracle-sink\r\n250 8BITMIME\r\n");
      else if (verb === "DATA") {
        inData = true;
        socket.write("354 go ahead\r\n");
      } else if (verb === "QUIT") socket.end("221 bye\r\n");
      else socket.write("250 OK\r\n");
    }
  });
  socket.on("error", () => {});
}).listen(port, "127.0.0.1");
