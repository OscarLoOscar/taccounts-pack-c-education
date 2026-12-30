---------------------------- MODULE TuitionReceiptConfirm ----------------------------
(*
  Model of education-cloud confirmTuitionReceipt.

  Code:
    education-cloud/src/server/services/education.ts  confirmTuitionReceipt
    education-cloud/src/server/services/trade-documents.ts  createTradeDocument, issueTradeDocument

  Each action is one await / one DB round-trip in that function.
  Two workers may run confirmTuitionReceipt at the same time.
  AllowCrash lets a worker die after posting and retry from the start,
  which is what a timed-out confirm request does when the clerk clicks again.
*)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Workers, Receipts, Target, Amount, InvoiceTotal, AllowCrash, MaxStarts

ASSUME Target \in [Workers -> Receipts]
ASSUME InvoiceTotal \in Nat /\ InvoiceTotal > 0
ASSUME MaxStarts \in Nat /\ MaxStarts >= 1

VARIABLES
  pc,              \* worker -> control point
  seenStatus,      \* worker -> receipt status observed at ReadReceipt
  seenDocPaid,     \* worker -> invoice TradeDocument.status = PAID observed
  seenInvPaid,     \* worker -> TuitionInvoice.status = PAID observed
  alreadyPaid,     \* worker -> sum of other CONFIRMED receipts
  starts,          \* worker -> how many times this worker began confirm
  receiptStatus,   \* receipt -> PENDING | CONFIRMED
  invoiceStatus,   \* ISSUED | PARTIAL | PAID
  invoiceDocPaid,  \* invoice TradeDocument marked PAID
  createdDocs,     \* receipt -> RECEIPT TradeDocuments created
  posted           \* receipt -> journal entries posted for that receipt

vars ==
  << pc, seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
     receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted >>

RECURSIVE SumOver(_, _)
SumOver(f, S) ==
  IF S = {} THEN 0
  ELSE LET r == CHOOSE x \in S : TRUE
       IN f[r] + SumOver(f, S \ {r})

PostedSum ==
  SumOver([r \in Receipts |-> Amount[r] * posted[r]], Receipts)

ConfirmedSum ==
  SumOver([r \in Receipts |-> IF receiptStatus[r] = "CONFIRMED" THEN Amount[r] ELSE 0], Receipts)

Init ==
  /\ pc = [w \in Workers |-> "idle"]
  /\ seenStatus = [w \in Workers |-> "PENDING"]
  /\ seenDocPaid = [w \in Workers |-> FALSE]
  /\ seenInvPaid = [w \in Workers |-> FALSE]
  /\ alreadyPaid = [w \in Workers |-> 0]
  /\ starts = [w \in Workers |-> 0]
  /\ receiptStatus = [r \in Receipts |-> "PENDING"]
  /\ invoiceStatus = "ISSUED"
  /\ invoiceDocPaid = FALSE
  /\ createdDocs = [r \in Receipts |-> 0]
  /\ posted = [r \in Receipts |-> 0]

(* confirmTuitionReceipt: findFirst receipt; CONFIRMED returns alreadyConfirmed *)
Start(w) ==
  /\ pc[w] = "idle"
  /\ starts[w] < MaxStarts
  /\ pc' = [pc EXCEPT ![w] = "read"]
  /\ starts' = [starts EXCEPT ![w] = starts[w] + 1]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, alreadyPaid,
                  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted >>

ReadReceipt(w) ==
  /\ pc[w] = "read"
  /\ seenStatus' = [seenStatus EXCEPT ![w] = receiptStatus[Target[w]]]
  /\ pc' = [pc EXCEPT ![w] =
              IF receiptStatus[Target[w]] = "CONFIRMED" THEN "done" ELSE "checkPaid"]
  /\ UNCHANGED << seenDocPaid, seenInvPaid, alreadyPaid, starts,
                  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted >>

(* if (doc.status === "PAID" || invoice.status === "PAID") throw *)
CheckPaid(w) ==
  /\ pc[w] = "checkPaid"
  /\ seenDocPaid' = [seenDocPaid EXCEPT ![w] = invoiceDocPaid]
  /\ seenInvPaid' = [seenInvPaid EXCEPT ![w] = (invoiceStatus = "PAID")]
  /\ pc' = [pc EXCEPT ![w] =
              IF invoiceDocPaid \/ invoiceStatus = "PAID" THEN "failed" ELSE "aggregate"]
  /\ UNCHANGED << seenStatus, alreadyPaid, starts, receiptStatus, invoiceStatus,
                  invoiceDocPaid, createdDocs, posted >>

(* aggregate CONFIRMED receipts for this invoice, excluding self *)
Aggregate(w) ==
  /\ pc[w] = "aggregate"
  /\ alreadyPaid' = [alreadyPaid EXCEPT ![w] =
        SumOver([r \in Receipts |->
                   IF r /= Target[w] /\ receiptStatus[r] = "CONFIRMED"
                   THEN Amount[r] ELSE 0], Receipts)]
  /\ pc' = [pc EXCEPT ![w] = "checkRemaining"]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, starts, receiptStatus,
                  invoiceStatus, invoiceDocPaid, createdDocs, posted >>

(* remaining = total - alreadyPaid; reject if remaining <= 0 or amount > remaining *)
CheckRemaining(w) ==
  /\ pc[w] = "checkRemaining"
  /\ LET remaining == InvoiceTotal - alreadyPaid[w]
     IN pc' = [pc EXCEPT ![w] =
                 IF remaining <= 0 \/ Amount[Target[w]] > remaining
                 THEN "failed" ELSE "createDoc"]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
                  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted >>

(* createTradeDocument: always inserts a new RECEIPT; sourceId is not unique *)
CreateDoc(w) ==
  /\ pc[w] = "createDoc"
  /\ createdDocs' = [createdDocs EXCEPT ![Target[w]] = createdDocs[Target[w]] + 1]
  /\ pc' = [pc EXCEPT ![w] = "post"]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
                  receiptStatus, invoiceStatus, invoiceDocPaid, posted >>

(* issueTradeDocument: postOrReuse keys on tdoc:receipt:<new doc id>, so each
   new document posts a new journal. If this receipt amount >= invoice total,
   the invoice TradeDocument is marked PAID. *)
Post(w) ==
  /\ pc[w] = "post"
  /\ posted' = [posted EXCEPT ![Target[w]] = posted[Target[w]] + 1]
  /\ invoiceDocPaid' = (invoiceDocPaid \/ Amount[Target[w]] >= InvoiceTotal)
  /\ pc' = [pc EXCEPT ![w] = "mark"]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
                  receiptStatus, invoiceStatus, createdDocs >>

(* crash / timeout after the journal is posted, before the receipt is CONFIRMED *)
Crash(w) ==
  /\ AllowCrash
  /\ pc[w] = "mark"
  /\ pc' = [pc EXCEPT ![w] = "idle"]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
                  receiptStatus, invoiceStatus, invoiceDocPaid, createdDocs, posted >>

(* final transaction: invoice PARTIAL/PAID, receipt CONFIRMED *)
Mark(w) ==
  /\ pc[w] = "mark"
  /\ receiptStatus' = [receiptStatus EXCEPT ![Target[w]] = "CONFIRMED"]
  /\ LET paid ==
           IF receiptStatus[Target[w]] = "CONFIRMED"
           THEN ConfirmedSum
           ELSE ConfirmedSum + Amount[Target[w]]
     IN /\ invoiceStatus' = IF paid >= InvoiceTotal THEN "PAID" ELSE "PARTIAL"
        /\ invoiceDocPaid' = (invoiceDocPaid \/ paid >= InvoiceTotal)
  /\ pc' = [pc EXCEPT ![w] = "done"]
  /\ UNCHANGED << seenStatus, seenDocPaid, seenInvPaid, alreadyPaid, starts,
                  createdDocs, posted >>

Done ==
  /\ \A w \in Workers :
        \/ pc[w] \in {"done", "failed"}
        \/ /\ AllowCrash
           /\ pc[w] = "idle"
           /\ starts[w] >= MaxStarts
  /\ UNCHANGED vars

Next ==
  \/ Done
  \/ \E w \in Workers :
        Start(w) \/ ReadReceipt(w) \/ CheckPaid(w) \/ Aggregate(w)
        \/ CheckRemaining(w) \/ CreateDoc(w) \/ Post(w) \/ Crash(w) \/ Mark(w)

Spec == Init /\ [][Next]_vars

(* One tuition receipt must post at most one bank/AR journal. *)
AtMostOneJournalPerReceipt ==
  \A r \in Receipts : posted[r] <= 1

(* Posted receipt journals must not exceed the tuition invoice total. *)
PostedNeverExceedsInvoice ==
  PostedSum <= InvoiceTotal

(* A CONFIRMED receipt must correspond to exactly one posted journal. *)
ConfirmedHasOnePost ==
  \A r \in Receipts :
    receiptStatus[r] = "CONFIRMED" => posted[r] = 1

(* If every confirm call has finished or crashed back to idle, a posted
   receipt must already be CONFIRMED. Otherwise the journal is orphaned. *)
NoOrphanPost ==
  (\A w \in Workers : pc[w] \in {"idle", "done", "failed"}) =>
    (\A r \in Receipts : posted[r] = 0 \/ receiptStatus[r] = "CONFIRMED")

=============================================================================
