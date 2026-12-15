export interface FieldUpdate {
  getItemName(): string;
  isSnapshot(): boolean;
  forEachField(callback: (name: string, position: number, value: string | null) => void): void;
  forEachChangedField(callback: (name: string, position: number, value: string | null) => void): void;
}

export interface LsSubscriptionListener {
  onSubscription?: () => void;
  onUnsubscription?: () => void;
  onSubscriptionError?: (code: number, message: string) => void;
  onItemUpdate?: (update: FieldUpdate) => void;
}

export interface LsSubscription {
  addListener(listener: LsSubscriptionListener): void;
  setDataAdapter?(name: string): void;
  setRequestedSnapshot?(snapshot: 'yes' | 'no'): void;
  setRequestedMaxFrequency?(frequency: string): void;
}

export interface LsConnectionDetails {
  setUser(user: string): void;
  setPassword(password: string): void;
}

export interface LsClient {
  connectionDetails: LsConnectionDetails;
  connect(): void;
  disconnect(): void;
  subscribe(subscription: LsSubscription): void;
  unsubscribe(subscription: LsSubscription): void;
  addListener(listener: { onStatusChange?: (status: string) => void }): void;
}

export interface LightstreamerFactory {
  createClient(endpoint: string): LsClient;
  createSubscription(mode: 'MERGE' | 'DISTINCT', items: string[], fields: string[]): LsSubscription;
}
