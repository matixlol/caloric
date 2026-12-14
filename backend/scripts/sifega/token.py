import base64,sys
M='radczmlqxh'  # digit -> letter map used by SIFeGA tokens
def tok(n):
    s=str(n); return base64.b64encode(f"key_token{M[len(s)]}{''.join(M[int(c)] for c in s)}{sum(map(int,s))*1679524}key_token".encode()).decode()
if __name__=='__main__':
    for a in sys.argv[1:]: print(tok(int(a)))
