import express from "express";
import chalk, { Level } from "chalk";

const app = express();
const level: Level = chalk.level;

app.get("/users/:id", (req, res) => {
  const id = req.param("id");
  res.sendfile(`/data/${id}.json`);
});

app.listen(3000, () => console.log(chalk.green("ready"), level));
