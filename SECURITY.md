# Security

Archivon is in early development and is not ready for real use.

- Every page and recording needs a signed-in user with the right permission. There is no default password.
- Nobody can give a permission that they don't have. Only administrators change roles and other administrators.
- A logo is checked by its content. An SVG file with scripts or outside links is refused.
- Anyone who may manage cameras or storage folders can make the server receive from a network address or test a folder. Give these permissions only to people you trust.
- There is no HTTPS yet. Archivon accepts connections from the same computer only, and refuses to start with any other address.
- It is meant for a private network or a VPN. Never open it to the internet.

Please report a vulnerability privately to the maintainers through the "Report a vulnerability" button on the repository's Security page, not in a public issue. Leave out real passwords, addresses and recordings.
