# Security

Nobody outside of the project has examined its security yet.

- Every page and recording needs a signed-in user with the right permission. There is no default password.
- Nobody can give a permission that they don't have. Only administrators change roles and other administrators.
- With a password that is good for one sign-in, nothing but choosing a new one is possible, on every address.
- Only administrators may delete recordings, unless they give this permission to another role. Deleting is noted in the audit log before it happens. Somebody with this permission can remove evidence for good, so give it to very few people.
- A logo is checked by its content. An SVG file with scripts or outside links is refused.
- Anyone who may manage cameras or storage folders can make the server receive from a network address or test a folder. Give these permissions only to people you trust.
- Camera passwords are encrypted in the data folder, but the key is in the same folder, because Archivon must start without anybody present. Who can read the whole data folder, or is an administrator of the computer, can get them. Give each camera a user that may only watch.
- Passwords of network folders are encrypted in the same way, belong to one shared folder, and are in no command line. Give Archivon a user that may write only there.
- A camera password is bound to the computer it was given for. Somebody who may change cameras can't send it elsewhere by changing the address.
- An HTTPS camera needs a trusted certificate, unless this check is turned off for it. Windows itself checks it, with its own list. A certificate of an organisation is refused when nobody says whether it was revoked. For HLS only the first connection of each start is checked, not the pieces that follow.
- RTSP, HTTP and RTMP without encryption send pictures, and some cameras also the password, readable over the network. Keep cameras in a network of their own.
- Other computers can connect only with HTTPS, TLS 1.3. The address without it works on the same computer only, and Archivon refuses to start with any other.
- It answers only to the names in its settings. Its cookie is sent only over HTTPS, and other websites can't use it.
- When Archivon makes its own certificate, its authority can vouch only for the names of this server. Its key stays in the protected data folder.
- On a server, the service has an account of its own without administrator rights. It can't change the program. Only administrators and the service can open the data folder.
- Archivon's own database listens on the same computer only and wants a password, which is made at the first start.
- **Backups contain the camera passwords together with their key,** and the users with their password hashes. Protect their folder like the server itself.
- The installer gets MongoDB from MongoDB's own server over HTTPS and compares it with a fixed fingerprint before it is started. MongoDB's program itself is not signed.
- The administrator password goes from the Setup window to the installer in a file that only administrators can read. It is deleted before anything else happens.
- The installer is not signed. Compare the fingerprint of the ZIP file. Inside, the installer checks every file against a list, which finds damage but not a forged package.
- It is meant for a private network or a VPN. Never open it to the internet.

Please report a vulnerability privately to the maintainers through the "Report a vulnerability" button on the repository's Security page, not in a public issue. Leave out real passwords, addresses and recordings.
