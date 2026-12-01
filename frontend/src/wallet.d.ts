import type { Eip1193Provider } from 'ethers';

type WalletEvents = {
  accountsChanged: string[];
  chainChanged: string;
  disconnect: { code: number; message: string };
};

type Subscribe = <E extends keyof WalletEvents>(
  event: E,
  listener: (value: WalletEvents[E]) => void,
) => void;

declare global {
  interface Window {
    ethereum?: Eip1193Provider & { on?: Subscribe; removeListener?: Subscribe };
  }
}
