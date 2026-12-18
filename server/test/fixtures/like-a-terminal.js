// Makes a program believe that a person types at a terminal, so that what it shows while typing can be tested.
process.stdin.isTTY = true;
process.stdin.setRawMode = () => process.stdin;
