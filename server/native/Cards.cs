// Says every two seconds how fast each network card is and what went through it, one line of JSON each time.
// Node.js has no function for this. It ends when stdin is closed, so it can't stay behind.
// Built by scripts/build-native.mjs with the compiler that every Windows has.
using System;
using System.Collections.Generic;
using System.Net.NetworkInformation;
using System.Threading;

static class Cards
{
    static string Look()
    {
        var cards = new List<string>();
        foreach (var card in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (card.OperationalStatus != OperationalStatus.Up || card.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
            try
            {
                var addresses = new List<string>();
                foreach (var a in card.GetIPProperties().UnicastAddresses) addresses.Add("\"" + a.Address.ToString().Split('%')[0] + "\"");
                var count = card.GetIPStatistics();
                cards.Add("{\"addresses\":[" + string.Join(",", addresses) + "],\"speed\":" + card.Speed + ",\"sent\":" + count.BytesSent + ",\"received\":" + count.BytesReceived
                    + ",\"wireless\":" + (card.NetworkInterfaceType == NetworkInterfaceType.Wireless80211 ? "true" : "false") + "}");
            }
            catch (NetworkInformationException) { }               // the card went away while we looked
        }
        return "[" + string.Join(",", cards) + "]";
    }

    static void Main()
    {
        new Thread(() => { while (Console.In.Read() >= 0) { } Environment.Exit(0); }) { IsBackground = true }.Start();
        for (; ; ) { Console.WriteLine(Look()); Thread.Sleep(2000); }
    }
}
