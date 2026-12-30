---------------------------- MODULE TuitionReceiptConfirm ----------------------------
(*
  Model of education-cloud confirmTuitionReceipt after the lock / reuse fix.

  Code:
    education-cloud/src/server/services/education.ts  confirmTuitionReceipt
    education-cloud/src/server/services/trade-documents.ts  createTradeDocument,
      issueTradeDocument, postOrReuse

  Claim is one transaction: lock the tuition invoice and receipt, count
  CONFIRMED plus already-claimed receipts, then find or create the RECEIPT
  document keyed by tuition-receipt:<id>. Post is idempotent per that
  document. Mark confirms the receipt. Crash may happen after Post.
*)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Workers, Receipts, Target, Amount, InvoiceTotal, AllowCrash, MaxStarts

ASSUME Target \in [Workers -> Receipts]
ASSUME InvoiceTotal \in Nat /\ InvoiceTotal > 0
ASSUME MaxStarts \in Nat /\ MaxStarts >= 1

VARIABLES
  pc,              \* worker -> control point
  starts,          \* worker -> how many times this worker began confirm
  lockHolder,      \* worker holding the invoice/receipt claim lock, or "none"
  receiptStatus,   \* receipt -> PENDING | CONFIRMED
  claimed,         \* receipt -> TRUE once tradeDocumentId is set
  invoiceStatus,   \* ISSUED | PARTIAL | PAID
  createdDocs,     \* receipt -> RECEIPT TradeDocuments created (0 or 1)
  posted           \* receipt -> journal entries posted for that receipt

vars ==
  << pc, starts, lockHolder, receiptStatus, claimed, invoiceStatus,
     createdDocs, posted >>

RECURSIVE SumOver(_, _)
SumOver(f, S) ==
  IF S = {} THEN 0
  ELSE LET r == CHOOSE x \in S : TRUE
       IN f[r] + SumOver(f, S \ {r})

PostedSum ==
  SumOver([r \in Receipts |-> Amount[r] * posted[r]], Receipts)

ClaimedSum(except) ==
  SumOver([r \in Receipts |->
             IF r /= except /\ (claimed[r] \/ receiptStatus[r] = "CONFIRMED")
             THEN Amount[r] ELSE 0], Receipts)

ConfirmedSum ==
  SumOver([r \in Receipts |-> IF receiptStatus[r] = "CONFIRMED" THEN Amount[r] ELSE 0], Receipts)

Init ==
  /\ pc = [w \in Workers |-> "idle"]
  /\ starts = [w \in Workers |-> 0]
  /\ lockHolder = "none"
  /\ receiptStatus = [r \in Receipts |-> "PENDING"]
  /\ claimed = [r \in Receipts |-> FALSE]
  /\ invoiceStatus = "ISSUED"
  /\ createdDocs = [r \in Receipts |-> 0]
  /\ posted = [r \in Receipts |-> 0]

Start(w) ==
  /\ pc[w] = "idle"
  /\ starts[w] < MaxStarts
  /\ pc' = [pc EXCEPT ![w] = "claim"]
  /\ starts' = [starts EXCEPT ![w] = starts[w] + 1]
  /\ UNCHANGED << lockHolder, receiptStatus, claimed, invoiceStatus, createdDocs, posted >>

(* Locked claim transaction: CONFIRMED returns; otherwise reserve remaining
   and reuse or create the single tuition-receipt document. *)
Claim(w) ==
  /\ pc[w] = "claim"
  /\ lockHolder = "none"
  /\ LET r == Target[w]
         recovering == posted[r] = 1
         remaining == InvoiceTotal - ClaimedSum(r)
     IN /\ lockHolder' = "none"
        /\ IF receiptStatus[r] = "CONFIRMED"
           THEN /\ pc' = [pc EXCEPT ![w] = "done"]
                /\ UNCHANGED << receiptStatus, claimed, createdDocs >>
           ELSE IF ~recovering /\ (remaining <= 0 \/ Amount[r] > remaining)
           THEN /\ pc' = [pc EXCEPT ![w] = "failed"]
                /\ UNCHANGED << receiptStatus, claimed, createdDocs >>
           ELSE /\ pc' = [pc EXCEPT ![w] = "post"]
                /\ claimed' = [claimed EXCEPT ![r] = TRUE]
                /\ createdDocs' = [createdDocs EXCEPT ![r] = 1]
                /\ UNCHANGED receiptStatus
  /\ UNCHANGED << starts, invoiceStatus, posted >>

(* issueTradeDocument / postOrReuse: posting the same receipt document twice
   reuses the existing journal. *)
Post(w) ==
  /\ pc[w] = "post"
  /\ posted' = [posted EXCEPT ![Target[w]] = 1]
  /\ pc' = [pc EXCEPT ![w] = "mark"]
  /\ UNCHANGED << starts, lockHolder, receiptStatus, claimed, invoiceStatus, createdDocs >>

Crash(w) ==
  /\ AllowCrash
  /\ pc[w] = "mark"
  /\ starts[w] < MaxStarts
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED << starts, lockHolder, receiptStatus, claimed, invoiceStatus,
                  createdDocs, posted >>

Mark(w) ==
  /\ pc[w] = "mark"
  /\ receiptStatus' = [receiptStatus EXCEPT ![Target[w]] = "CONFIRMED"]
  /\ LET paid ==
           IF receiptStatus[Target[w]] = "CONFIRMED"
           THEN ConfirmedSum
           ELSE ConfirmedSum + Amount[Target[w]]
     IN invoiceStatus' = IF paid >= InvoiceTotal THEN "PAID" ELSE "PARTIAL"
  /\ pc' = [pc EXCEPT ![w] = "done"]
  /\ UNCHANGED << starts, lockHolder, claimed, createdDocs, posted >>

Done ==
  /\ \A w \in Workers : pc[w] \in {"done", "failed"}
  /\ UNCHANGED vars

Next ==
  \/ Done
  \/ \E w \in Workers :
        Start(w) \/ Claim(w) \/ Post(w) \/ Crash(w) \/ Mark(w)

Spec == Init /\ [][Next]_vars

AtMostOneJournalPerReceipt ==
  \A r \in Receipts : posted[r] <= 1

PostedNeverExceedsInvoice ==
  PostedSum <= InvoiceTotal

ConfirmedHasOnePost ==
  \A r \in Receipts :
    receiptStatus[r] = "CONFIRMED" => posted[r] = 1

(* Crash may leave a posted receipt PENDING until retry. Once every confirm
   call has finished, a posted receipt must be CONFIRMED. *)
NoOrphanPost ==
  (\A w \in Workers : pc[w] \in {"done", "failed"}) =>
    (\A r \in Receipts : posted[r] = 0 \/ receiptStatus[r] = "CONFIRMED")

AtMostOneDocPerReceipt ==
  \A r \in Receipts : createdDocs[r] <= 1

=============================================================================
