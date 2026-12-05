"""Prepare the two-sided proxy settings for an observed connector address."""

import argparse
from ipaddress import ip_address
import os
from pathlib import Path
from secrets import token_hex


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('connector_address', type=ip_address)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    if args.connector_address.is_unspecified or args.connector_address.is_multicast or '%' in str(args.connector_address):
        parser.error('Use one observed connector address, without a zone or subnet')
    os.umask(0o077)
    args.output.mkdir(mode=0o700)
    token = token_hex(32)
    files = {
        'proxy-peer.env': f'AI_JUDGE_STAGING_PROXY_PEER_TOKEN={token}\n',
        'visitor-trust.map': f'{args.connector_address.compressed} 1;\n',
        'visitor-token.map': f'~^/ "{token}";\n',
    }
    for filename, content in files.items():
        with (args.output / filename).open('x', encoding='ascii', newline='\n') as file:
            file.write(content)


if __name__ == '__main__':
    main()
