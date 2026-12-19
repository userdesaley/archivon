# Security

Archivon is in early development and is not ready for real use.

- Every page and recording needs a signed-in user with the right permission. There is no default password.
- Nobody can give a permission that they don't have. Only administrators change roles and other administrators.
- With a password that is good for one sign-in, nothing but choosing a new one is possible, on every address.
- A logo is checked by its content. An SVG file with scripts or outside links is refused.
- Anyone who may manage cameras or storage folders can make the server receive from a network address or test a folder. Give these permissions only to people you trust.
- Camera passwords are encrypted in the data folder, but the key is in the same folder, because Archivon must start without anybody present. Who can read the whole data folder, or is an administrator of the computer, can get them. Give each camera a user that may only watch.
- A camera password is bound to the computer it was given for. Somebody who may change cameras can't send it elsewhere by changing the address.
- An HTTPS camera needs a trusted certificate, unless this check is turned off for it. For HLS only the first connection of each start is checked, not the pieces that follow.
- RTSP, HTTP and RTMP without encryption send pictures, and some cameras also the password, readable over the network. Keep cameras in a network of their own.
- There is no HTTPS yet. Archivon accepts connections from the same computer only, and refuses to start with any other address.
- It is meant for a private network or a VPN. Never open it to the internet.

Please report a vulnerability privately to the maintainers through the "Report a vulnerability" button on the repository's Security page, not in a public issue. Leave out real passwords, addresses and recordings.
