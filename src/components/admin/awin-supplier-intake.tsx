"use client";
import { useState } from "react";
import { AwinFeedListPreview } from "@/components/admin/awin-feed-list-preview";
import { AwinFeedPreview } from "@/components/admin/awin-feed-preview";
export function AwinSupplierIntake() {
  const [selection, setSelection] = useState<{advertiserId:string;advertiserName:string;feedId:string;feedName:string;region:string}>({advertiserId:"",advertiserName:"",feedId:"",feedName:"",region:""});
  return <><AwinFeedListPreview onSelect={setSelection}/><AwinFeedPreview key={selection.advertiserId + ":" + selection.feedId} advertiserId={selection.advertiserId} advertiserName={selection.advertiserName} feedId={selection.feedId} feedName={selection.feedName} region={selection.region}/></>;
}
