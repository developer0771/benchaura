import type { QuerySnapshot } from 'firebase/firestore';

// One counter per subscription: neither cached history nor the initial
// server snapshot should create unread notifications.
export function unreadCounter(uid: string) {
  let synced = false;
  return (snapshot: Pick<QuerySnapshot, 'metadata' | 'docChanges'>) => {
    if (!synced) {
      synced = !snapshot.metadata.fromCache;
      return 0;
    }
    return snapshot.docChanges().filter(change =>
      change.type === 'added' && change.doc.get('senderUid') !== uid
    ).length;
  };
}
